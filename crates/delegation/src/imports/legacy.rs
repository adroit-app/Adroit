//! The old store is read through a snapshot; none of its launch credentials are selected.
use super::*;
use adroit_protocol::delegation::imported::{Content, Party};

struct Session {
    party: Party,
    parent: Option<String>,
    started: u64,
}

pub(super) struct Identities {
    sessions: BTreeMap<String, Session>,
    codes: BTreeMap<String, Party>,
}

fn time(value: i64) -> io::Result<u64> {
    u64::try_from(value).map_err(|_| invalid("a legacy record has a negative time"))
}
fn bit(value: i64) -> io::Result<bool> {
    match value {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(invalid("a legacy record has an invalid boolean")),
    }
}

impl Identities {
    pub(super) fn read(source: &Connection) -> io::Result<Self> {
        let mut sessions = BTreeMap::new();
        let mut codes = BTreeMap::new();
        let mut query=source.prepare("SELECT id,parent,agent,name,cwd,code,started_ms FROM sessions ORDER BY started_ms,id").map_err(database)?;
        let mut rows = query.query([]).map_err(database)?;
        while let Some(row) = rows.next().map_err(database)? {
            let party = Party {
                id: row.get(0).map_err(database)?,
                code: row.get(5).map_err(database)?,
                agent: row.get(2).map_err(database)?,
                name: row.get(3).map_err(database)?,
                cwd: row.get(4).map_err(database)?,
            };
            if party.id.is_empty() || party.code.is_empty() {
                return Err(invalid("a legacy session has no retained identity"));
            }
            let session = Session {
                parent: row.get(1).map_err(database)?,
                started: time(row.get(6).map_err(database)?)?,
                party: party.clone(),
            };
            codes.insert(party.code.clone(), party.clone());
            if sessions.insert(party.id.clone(), session).is_some() {
                return Err(invalid("the legacy store repeats a session identity"));
            }
        }
        Ok(Self { sessions, codes })
    }

    fn by_id(&self, id: &str) -> io::Result<Party> {
        self.sessions
            .get(id)
            .map(|session| session.party.clone())
            .ok_or_else(|| invalid("a legacy record refers to an unknown session"))
    }
    pub(super) fn by_code(&self, code: &str) -> io::Result<Party> {
        self.codes
            .get(code)
            .cloned()
            .ok_or_else(|| invalid("a legacy record or mapping refers to an unknown conversation"))
    }
}

pub(super) fn records(
    source: &Connection,
    identities: &Identities,
    mut emit: impl FnMut(String, Option<u64>, Content, Vec<String>) -> io::Result<()>,
) -> io::Result<()> {
    for session in identities.sessions.values() {
        if let Some(parent) = &session.parent {
            let parent = identities.by_id(parent)?;
            let child = session.party.clone();
            emit(
                format!("opener:{}", child.id),
                Some(session.started),
                Content::Opener {
                    parent: parent.clone(),
                    child: child.clone(),
                },
                vec![parent.code, child.code],
            )?;
        }
    }
    let mut query=source.prepare("SELECT id,sender,outside,recipient,kind,body,sent_ms,delivered,delivered_ms FROM messages ORDER BY seq").map_err(database)?;
    let mut rows = query.query([]).map_err(database)?;
    while let Some(row) = rows.next().map_err(database)? {
        let id: String = row.get(0).map_err(database)?;
        let sender: Option<String> = row.get(1).map_err(database)?;
        let sender = sender
            .as_deref()
            .map(|id| identities.by_id(id))
            .transpose()?;
        let outside: Option<String> = row.get(2).map_err(database)?;
        if sender.is_none() && outside.is_none() {
            return Err(invalid("a legacy message has no sender"));
        }
        let recipient = identities.by_id(&row.get::<_, String>(3).map_err(database)?)?;
        let kind: String = row.get(4).map_err(database)?;
        if !matches!(
            kind.as_str(),
            "message" | "request" | "declined" | "relayed"
        ) {
            return Err(invalid("a legacy message has an unsupported kind"));
        }
        let mut codes = vec![recipient.code.clone()];
        if outside.is_none()
            && let Some(sender) = &sender
        {
            codes.push(sender.code.clone());
        }
        let content = Content::Message {
            sender,
            outside,
            recipient,
            message_kind: kind,
            body: row.get(5).map_err(database)?,
            delivered: bit(row.get(7).map_err(database)?)?,
            delivered_at: row
                .get::<_, Option<i64>>(8)
                .map_err(database)?
                .map(time)
                .transpose()?,
        };
        emit(
            format!("message:{id}"),
            Some(time(row.get(6).map_err(database)?)?),
            content,
            codes,
        )?;
    }
    let mut query=source.prepare("SELECT id,proposer,recipients,body,proposed_ms,decision,decided_ms FROM relays ORDER BY proposed_ms,id").map_err(database)?;
    let mut rows = query.query([]).map_err(database)?;
    while let Some(row) = rows.next().map_err(database)? {
        let id: String = row.get(0).map_err(database)?;
        let proposer = identities.by_id(&row.get::<_, String>(1).map_err(database)?)?;
        let codes: Vec<String> = serde_json::from_str(&row.get::<_, String>(2).map_err(database)?)
            .map_err(|_| invalid("legacy relay recipients do not read"))?;
        let recipients = codes
            .iter()
            .map(|code| identities.by_code(code))
            .collect::<io::Result<Vec<_>>>()?;
        let decision: Option<String> = row.get(5).map_err(database)?;
        if decision
            .as_ref()
            .is_some_and(|decision| !matches!(decision.as_str(), "approved" | "declined"))
        {
            return Err(invalid("a legacy relay has an unsupported decision"));
        }
        let mut participants = codes;
        participants.push(proposer.code.clone());
        emit(
            format!("relay:{id}"),
            Some(time(row.get(4).map_err(database)?)?),
            Content::Relay {
                proposer,
                recipients,
                body: row.get(3).map_err(database)?,
                decision,
                decided_at: row
                    .get::<_, Option<i64>>(6)
                    .map_err(database)?
                    .map(time)
                    .transpose()?,
            },
            participants,
        )?;
    }
    let mut query = source
        .prepare("SELECT seq,code,at_ms,ops FROM timeline ORDER BY seq")
        .map_err(database)?;
    let mut rows = query.query([]).map_err(database)?;
    while let Some(row) = rows.next().map_err(database)? {
        let sequence: i64 = row.get(0).map_err(database)?;
        let code: String = row.get(1).map_err(database)?;
        let conversation = identities.by_code(&code)?;
        let ops: serde_json::Value =
            serde_json::from_str(&row.get::<_, String>(3).map_err(database)?)
                .map_err(|_| invalid("legacy timeline operations do not read"))?;
        serde_json::from_value::<Vec<adroit_protocol::timeline::Op>>(ops.clone())
            .map_err(|_| invalid("legacy timeline operations are unsupported"))?;
        emit(
            format!("timeline:{sequence}"),
            Some(time(row.get(2).map_err(database)?)?),
            Content::Timeline { conversation, ops },
            vec![code],
        )?;
    }
    let mut query = source
        .prepare("SELECT sender,recipient,taken_up FROM requesters ORDER BY sender,recipient")
        .map_err(database)?;
    let mut rows = query.query([]).map_err(database)?;
    while let Some(row) = rows.next().map_err(database)? {
        let sender = identities.by_code(&row.get::<_, String>(0).map_err(database)?)?;
        let recipient = identities.by_code(&row.get::<_, String>(1).map_err(database)?)?;
        let codes = vec![sender.code.clone(), recipient.code.clone()];
        let key = serde_json::to_string(&("grant", &sender.code, &recipient.code))
            .map_err(io::Error::other)?;
        emit(
            key,
            None,
            Content::Grant {
                sender,
                recipient,
                allowed: bit(row.get(2).map_err(database)?)?,
            },
            codes,
        )?;
    }
    Ok(())
}
