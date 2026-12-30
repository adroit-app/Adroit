//! A window's review and its deliveries commit together.

use super::*;
use adroit_protocol::relay::{Decision, Proposal, Relayed};

pub(super) const SCHEMA: &str = "
CREATE TABLE relays (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, proposer TEXT NOT NULL, proposal TEXT NOT NULL, decision TEXT NOT NULL, state TEXT GENERATED ALWAYS AS (json_extract(decision, '$.state')) STORED);
CREATE INDEX relays_from ON relays(proposer, sequence);
CREATE INDEX relays_pending ON relays(state, sequence);
CREATE TABLE relay_recipients (relay TEXT NOT NULL, code TEXT NOT NULL, PRIMARY KEY(relay,code));
CREATE INDEX relays_to ON relay_recipients(code,relay);
CREATE TABLE relay_inputs (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, code TEXT NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('direct','relayed')), state TEXT NOT NULL CHECK(state IN ('pending','accepted','rejected')));
CREATE INDEX relay_input_order ON relay_inputs(code,sequence);
";

// Direct inputs recorded before this column keep no text and never match.
pub(super) const TEXT_SCHEMA: &str = "ALTER TABLE relay_inputs ADD COLUMN text TEXT;";

fn conversation(code: &str) -> io::Result<()> {
    if code.is_empty() || code.len() > 64 {
        return Err(invalid("a relay needs a retained conversation code"));
    }
    Ok(())
}

// Approval must cover what was visible, including how the words read.
fn hidden(c: char) -> bool {
    (c.is_control() && c != '\n' && c != '\t')
        || matches!(c,
        '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
        | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{e0000}'..='\u{e007f}')
}

impl Store {
    pub fn propose_relay(
        &self,
        id: &str,
        proposer: &Party,
        recipients: &[Party],
        body: &str,
        at: u64,
    ) -> io::Result<Proposal> {
        self.propose_or_send_relay(id, proposer, recipients, body, at, &[])
    }

    /// Whether `body` repeats a whole direct user prompt of `code` that no
    /// received relayed words have since preceded.
    pub fn quotes_direct_prompt(&self, code: &str, body: &str) -> io::Result<bool> {
        quotes(&*self.connection()?, code, body)
    }

    /// Words that repeat a direct user prompt go at once to the `available`
    /// recipients, which the server resolved, never the agent; any other
    /// words wait for a window's review.
    pub fn propose_or_send_relay(
        &self,
        id: &str,
        proposer: &Party,
        recipients: &[Party],
        body: &str,
        at: u64,
        available: &[Party],
    ) -> io::Result<Proposal> {
        conversation(&proposer.code)?;
        if id.is_empty()
            || id.len() > 128
            || body.trim().is_empty()
            || body.len() > 64 * 1024
            || body.chars().any(hidden)
        {
            return Err(invalid(
                "a proposal needs an id and visible words within 64 KiB",
            ));
        }
        let mut unique: Vec<Party> = Vec::new();
        for recipient in recipients {
            conversation(&recipient.code)?;
            if recipient.code == proposer.code {
                return Err(invalid("a conversation cannot relay words to itself"));
            }
            if !unique.iter().any(|known| known.code == recipient.code) {
                unique.push(recipient.clone());
            }
        }
        if unique.is_empty() || unique.len() > 32 {
            return Err(invalid(
                "a proposal needs between 1 and 32 different recipients",
            ));
        }
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        if let Some(existing) = read(&transaction, id)? {
            if existing.proposer.code == proposer.code
                && existing.body == body
                && existing
                    .recipients
                    .iter()
                    .map(|party| &party.code)
                    .eq(unique.iter().map(|party| &party.code))
            {
                return Ok(existing);
            }
            return Err(invalid(
                "this proposal id already names different words or recipients",
            ));
        }
        let last: Option<String> = transaction.query_row("SELECT origin FROM relay_inputs WHERE code=?1 AND ((origin='relayed' AND state!='rejected') OR (origin='direct' AND state='accepted')) ORDER BY sequence DESC LIMIT 1", [&proposer.code], |row|row.get(0)).optional().map_err(database)?;
        if last.as_deref() == Some("relayed") {
            return Err(invalid(
                "relayed user words are not yours to pass on; wait for direct input from the user",
            ));
        }
        if available
            .iter()
            .any(|party| !unique.iter().any(|known| known.code == party.code))
        {
            return Err(invalid("only a named recipient can receive the words"));
        }
        let sending = !available.is_empty() && quotes(&transaction, &proposer.code, body)?;
        let waiting: i64 = transaction
            .query_row(
                "SELECT COUNT(*) FROM relays WHERE proposer=?1 AND state='pending'",
                [&proposer.code],
                |row| row.get(0),
            )
            .map_err(database)?;
        if !sending && waiting >= 3 {
            return Err(invalid(
                "three proposals already await the user; let the user decide first",
            ));
        }
        let mut proposal = Proposal {
            sequence: 0,
            id: id.into(),
            proposer: proposer.clone(),
            recipients: unique,
            body: body.into(),
            at,
            decision: Decision::Pending,
        };
        let encoded = serde_json::to_string(&proposal).map_err(io::Error::other)?;
        if encoded.len() > 1024 * 1024 {
            return Err(invalid(
                "a proposal and its recipient snapshots must fit within 1 MiB",
            ));
        }
        transaction
            .execute(
                "INSERT INTO relays(id,proposer,proposal,decision) VALUES (?1,?2,?3,?4)",
                params![
                    id,
                    proposer.code,
                    encoded,
                    serde_json::to_string(&proposal.decision).map_err(io::Error::other)?
                ],
            )
            .map_err(database)?;
        proposal.sequence =
            u64::try_from(transaction.last_insert_rowid()).map_err(io::Error::other)?;
        for recipient in &proposal.recipients {
            transaction
                .execute(
                    "INSERT INTO relay_recipients(relay,code) VALUES (?1,?2)",
                    params![id, recipient.code],
                )
                .map_err(database)?;
        }
        if sending {
            let everyone: Vec<String> = proposal
                .recipients
                .iter()
                .map(|party| party.code.clone())
                .collect();
            if !send(&transaction, &mut proposal, everyone, available, at, true)? && waiting >= 3 {
                return Err(invalid(
                    "three proposals already await the user; let the user decide first",
                ));
            }
        }
        transaction.commit().map_err(database)?;
        Ok(proposal)
    }

    pub fn relay(&self, id: &str) -> io::Result<Option<Proposal>> {
        read(&*self.connection()?, id)
    }

    pub fn relays_of(&self, code: &str) -> io::Result<Vec<Proposal>> {
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT sequence,proposal,decision FROM relays WHERE proposer=?1 OR id IN (SELECT relay FROM relay_recipients WHERE code=?1) ORDER BY sequence").map_err(database)?;
        statement
            .query_map([code], row)
            .map_err(database)?
            .map(|value| decode(value.map_err(database)?))
            .collect()
    }

    pub fn pending_relay_count(&self) -> io::Result<u64> {
        let count: i64 = self
            .connection()?
            .query_row(
                "SELECT COUNT(*) FROM relays WHERE state='pending'",
                [],
                |row| row.get(0),
            )
            .map_err(database)?;
        u64::try_from(count).map_err(io::Error::other)
    }

    pub fn relay_page(
        &self,
        code: Option<&str>,
        after: u64,
        limit: usize,
        pending: bool,
    ) -> io::Result<Vec<Proposal>> {
        let after =
            i64::try_from(after).map_err(|_| invalid("the proposal cursor is too large"))?;
        let limit = i64::try_from(limit.min(100)).map_err(io::Error::other)?;
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT sequence,proposal,decision FROM relays WHERE (?1 IS NULL OR proposer=?1 OR id IN (SELECT relay FROM relay_recipients WHERE code=?1)) AND sequence>?2 AND (?3=0 OR state='pending') ORDER BY sequence LIMIT ?4").map_err(database)?;
        statement
            .query_map(params![code, after, pending, limit], row)
            .map_err(database)?
            .map(|value| decode(value.map_err(database)?))
            .collect()
    }

    pub fn decline_relay(&self, id: &str, at: u64) -> io::Result<Proposal> {
        Ok(self.decline_relay_telling(id, at, |_| None)?.0)
    }

    /// Declines as [`Self::decline_relay`] does, and tells the proposer what
    /// `told` says of the declined proposal in the same step, so that neither
    /// is retained without the other.
    pub fn decline_relay_telling(
        &self,
        id: &str,
        at: u64,
        told: impl FnOnce(&Proposal) -> Option<String>,
    ) -> io::Result<(Proposal, Option<Message>)> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let mut proposal =
            read(&transaction, id)?.ok_or_else(|| invalid("no proposal has this id"))?;
        match proposal.decision {
            Decision::Pending => proposal.decision = Decision::Declined { at },
            Decision::Declined { .. } => return Ok((proposal, None)),
            Decision::Approved { .. } => {
                return Err(invalid("the user already approved these words"));
            }
        }
        save(&transaction, &proposal)?;
        let notice = tell_in(&transaction, &proposal, at, told)?;
        transaction.commit().map_err(database)?;
        Ok((proposal, notice))
    }

    /// Available recipients were resolved by the window's server, never by an agent.
    pub fn approve_relay(
        &self,
        id: &str,
        selected: &[String],
        available: &[Party],
        at: u64,
    ) -> io::Result<Proposal> {
        Ok(self
            .approve_relay_telling(id, selected, available, at, |_| None)?
            .0)
    }

    /// Approves as [`Self::approve_relay`] does, and tells the proposer what
    /// `told` says of the approved proposal in the same step, so that neither
    /// is retained without the other.
    pub fn approve_relay_telling(
        &self,
        id: &str,
        selected: &[String],
        available: &[Party],
        at: u64,
        told: impl FnOnce(&Proposal) -> Option<String>,
    ) -> io::Result<(Proposal, Option<Message>)> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let mut proposal =
            read(&transaction, id)?.ok_or_else(|| invalid("no proposal has this id"))?;
        if selected.is_empty()
            || selected
                .iter()
                .any(|code| !proposal.recipients.iter().any(|party| &party.code == code))
        {
            return Err(invalid(
                "approval must select recipients from the reviewed proposal",
            ));
        }
        let chosen: Vec<String> = proposal
            .recipients
            .iter()
            .filter(|party| selected.contains(&party.code))
            .map(|party| party.code.clone())
            .collect();
        match &proposal.decision {
            Decision::Approved { selected, .. } if *selected == chosen => {
                return Ok((proposal, None));
            }
            Decision::Pending => (),
            _ => return Err(invalid("this proposal already has another decision")),
        }
        if available.iter().any(|party| !chosen.contains(&party.code)) {
            return Err(invalid(
                "an unreviewed recipient cannot receive approved words",
            ));
        }
        if !send(&transaction, &mut proposal, chosen, available, at, false)? {
            return Err(invalid(
                "none of the reviewed recipients can receive these words",
            ));
        }
        let notice = tell_in(&transaction, &proposal, at, told)?;
        transaction.commit().map_err(database)?;
        Ok((proposal, notice))
    }

    /// `text` is what the user typed, kept so the user's own words can be
    /// recognised when the conversation passes them on.
    pub fn begin_user_input(&self, code: &str, token: &str, text: Option<&str>) -> io::Result<u64> {
        if token.is_empty() || token.len() > 256 {
            return Err(invalid(
                "a direct input needs its host's unique request identity",
            ));
        }
        self.begin_input(code, token, text)
    }

    pub(super) fn begin_input(
        &self,
        code: &str,
        token: &str,
        text: Option<&str>,
    ) -> io::Result<u64> {
        conversation(code)?;
        // No proposal can be longer, so a longer prompt can never be repeated.
        let text = text
            .map(str::trim)
            .filter(|text| !text.is_empty() && text.len() <= 64 * 1024);
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        transaction.execute("INSERT INTO relay_inputs(id,code,origin,state,text) VALUES (?1,?2,'direct','pending',?3) ON CONFLICT(id) DO NOTHING",params![token,code,text]).map_err(database)?;
        let (sequence, owner, origin): (i64, String, String) = transaction
            .query_row(
                "SELECT sequence,code,origin FROM relay_inputs WHERE id=?1",
                [token],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(database)?;
        if owner != code || origin != "direct" {
            return Err(invalid("this input identity belongs to another origin"));
        }
        transaction.commit().map_err(database)?;
        u64::try_from(sequence).map_err(io::Error::other)
    }

    pub fn confirm_user_input(&self, code: &str, sequence: u64) -> io::Result<()> {
        let changed=self.connection()?.execute("UPDATE relay_inputs SET state='accepted' WHERE sequence=?1 AND code=?2 AND origin='direct'",params![i64::try_from(sequence).map_err(io::Error::other)?,code]).map_err(database)?;
        if changed != 1 {
            return Err(invalid(
                "the direct input does not belong to this conversation",
            ));
        }
        Ok(())
    }
}

/// Retains for the proposer what `told` says of the decided `proposal`, as a
/// notice of its own.
fn tell_in(
    connection: &Connection,
    proposal: &Proposal,
    at: u64,
    told: impl FnOnce(&Proposal) -> Option<String>,
) -> io::Result<Option<Message>> {
    let Some(body) = told(proposal) else {
        return Ok(None);
    };
    let draft = Draft {
        id: format!("adroit-relay:{}:decided", proposal.sequence),
        kind: Kind::Notice,
        relay: None,
        sender: proposal.proposer.clone(),
        recipient: proposal.proposer.clone(),
        body,
        at,
    };
    words(&draft)?;
    append_in(connection, draft).map(Some)
}

/// Queues the words for the `chosen` recipients that are `available` and
/// records the decision; nothing is recorded when none of them is.
fn send(
    connection: &Connection,
    proposal: &mut Proposal,
    chosen: Vec<String>,
    available: &[Party],
    at: u64,
    quoted: bool,
) -> io::Result<bool> {
    let mut sent = Vec::new();
    let mut missed = Vec::new();
    for (index, recipient) in proposal
        .recipients
        .iter()
        .enumerate()
        .filter(|(_, party)| chosen.contains(&party.code))
    {
        let Some(current) = available.iter().find(|party| party.code == recipient.code) else {
            missed.push(recipient.clone());
            continue;
        };
        let message = append_in(
            connection,
            Draft {
                id: format!("adroit-relay:{}:{index}", proposal.sequence),
                kind: Kind::Relayed,
                relay: Some(Relayed {
                    proposal: proposal.id.clone(),
                    approved_at: at,
                    quoted,
                }),
                sender: proposal.proposer.clone(),
                recipient: current.clone(),
                body: proposal.body.clone(),
                at,
            },
        )?;
        sent.push(message.draft.id);
    }
    if sent.is_empty() {
        return Ok(false);
    }
    proposal.decision = Decision::Approved {
        at,
        selected: chosen,
        sent,
        missed,
        quoted,
    };
    save(connection, proposal)?;
    Ok(true)
}

// Surrounding whitespace is not part of what the user said; everything else is.
fn quotes(connection: &Connection, code: &str, body: &str) -> io::Result<bool> {
    let body = body.trim();
    if body.is_empty() {
        return Ok(false);
    }
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM relay_inputs WHERE code=?1 AND origin='direct' AND text=?2 AND sequence > COALESCE((SELECT MAX(sequence) FROM relay_inputs WHERE code=?1 AND origin='relayed' AND state!='rejected'),0))",
            params![code, body],
            |row| row.get(0),
        )
        .map_err(database)
}

fn save(connection: &Connection, proposal: &Proposal) -> io::Result<()> {
    connection
        .execute(
            "UPDATE relays SET decision=?1 WHERE id=?2",
            params![
                serde_json::to_string(&proposal.decision).map_err(io::Error::other)?,
                proposal.id
            ],
        )
        .map_err(database)?;
    Ok(())
}
fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(i64, String, String)> {
    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
}
fn decode((sequence, proposal, decision): (i64, String, String)) -> io::Result<Proposal> {
    let mut proposal: Proposal = serde_json::from_str(&proposal).map_err(io::Error::other)?;
    proposal.sequence = u64::try_from(sequence).map_err(io::Error::other)?;
    proposal.decision = serde_json::from_str(&decision).map_err(io::Error::other)?;
    Ok(proposal)
}
fn read(connection: &Connection, id: &str) -> io::Result<Option<Proposal>> {
    connection
        .query_row(
            "SELECT sequence,proposal,decision FROM relays WHERE id=?1",
            [id],
            row,
        )
        .optional()
        .map_err(database)?
        .map(decode)
        .transpose()
}

pub(super) fn begin_delivery(connection: &Connection, message: &Message) -> io::Result<()> {
    if message.draft.relay.is_none() {
        return Err(invalid("relayed words need their window approval"));
    }
    connection
        .execute(
            "INSERT INTO relay_inputs(id,code,origin,state) VALUES (?1,?2,'relayed','pending')",
            params![
                format!("relay:{}", message.draft.id),
                message.draft.recipient.code
            ],
        )
        .map_err(database)?;
    Ok(())
}

pub(super) fn receipt(
    connection: &Connection,
    message: &Message,
    accepted: bool,
) -> io::Result<()> {
    if message.draft.kind != Kind::Relayed {
        return Ok(());
    }
    let changed = connection
        .execute(
            "UPDATE relay_inputs SET state=?1 WHERE id=?2 AND origin='relayed'",
            params![
                if accepted { "accepted" } else { "rejected" },
                format!("relay:{}", message.draft.id)
            ],
        )
        .map_err(database)?;
    if changed != 1 {
        return Err(invalid("the relay handover has no retained origin"));
    }
    Ok(())
}
