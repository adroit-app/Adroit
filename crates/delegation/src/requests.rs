use super::*;

pub(super) const SCHEMA: &str = "
ALTER TABLE messages ADD COLUMN handling TEXT;
CREATE TABLE openers (recipient TEXT PRIMARY KEY, sender TEXT NOT NULL, party TEXT NOT NULL);
CREATE TABLE request_grants (sender TEXT NOT NULL, recipient TEXT NOT NULL, allowed INTEGER NOT NULL CHECK(allowed IN (0,1)), party TEXT NOT NULL, PRIMARY KEY(sender,recipient));
";

pub(super) fn pair(sender: &str, recipient: &str) -> io::Result<()> {
    if sender.is_empty()
        || recipient.is_empty()
        || sender.len() > 64
        || recipient.len() > 64
        || sender == recipient
    {
        return Err(invalid(
            "a work grant needs two different conversation codes",
        ));
    }
    Ok(())
}

pub(super) fn takes(connection: &Connection, sender: &str, recipient: &str) -> io::Result<bool> {
    pair(sender, recipient)?;
    let choice: Option<bool> = connection
        .query_row(
            "SELECT allowed FROM request_grants WHERE sender=?1 AND recipient=?2",
            params![sender, recipient],
            |row| row.get(0),
        )
        .optional()
        .map_err(database)?;
    match choice {
        Some(allowed) => Ok(allowed),
        None => connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM openers WHERE sender=?1 AND recipient=?2)
                     OR EXISTS(SELECT 1 FROM parents WHERE parent=?1 AND child=?2)",
                params![sender, recipient],
                |row| row.get(0),
            )
            .map_err(database),
    }
}

impl Store {
    /// Only the authenticated opener records provenance, once per conversation.
    pub fn remember_opener(&self, recipient: &str, sender: &Party) -> io::Result<()> {
        pair(&sender.code, recipient)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let existing: Option<String> = transaction
            .query_row(
                "SELECT sender FROM openers WHERE recipient=?1",
                [recipient],
                |row| row.get(0),
            )
            .optional()
            .map_err(database)?;
        if let Some(existing) = existing {
            return if existing == sender.code {
                Ok(())
            } else {
                Err(invalid("this conversation already has another opener"))
            };
        }
        transaction
            .execute(
                "INSERT INTO openers(recipient,sender,party) VALUES (?1,?2,?3)",
                params![
                    recipient,
                    sender.code,
                    serde_json::to_string(sender).map_err(io::Error::other)?
                ],
            )
            .map_err(database)?;
        transaction.commit().map_err(database)
    }

    pub fn opened_by(&self, recipient: &str) -> io::Result<Option<Party>> {
        let connection = self.connection()?;
        opener(&connection, recipient)
    }

    pub fn takes_requests(&self, sender: &str, recipient: &str) -> io::Result<bool> {
        takes(&*self.connection()?, sender, recipient)
    }

    /// A window's explicit choice overrides the default. None restores it.
    pub fn grant(&self, sender: &Party, recipient: &str, allowed: Option<bool>) -> io::Result<()> {
        pair(&sender.code, recipient)?;
        let connection = self.connection()?;
        if let Some(allowed) = allowed {
            connection.execute("INSERT INTO request_grants(sender,recipient,allowed,party) VALUES (?1,?2,?3,?4) ON CONFLICT(sender,recipient) DO UPDATE SET allowed=excluded.allowed,party=excluded.party", params![sender.code,recipient,allowed,serde_json::to_string(sender).map_err(io::Error::other)?]).map_err(database)?;
        } else {
            connection
                .execute(
                    "DELETE FROM request_grants WHERE sender=?1 AND recipient=?2",
                    params![sender.code, recipient],
                )
                .map_err(database)?;
        }
        Ok(())
    }

    pub fn requesters(&self, recipient: &str) -> io::Result<Vec<Requester>> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction().map_err(database)?;
        let mut senders = Vec::new();
        if let Some(sender) = opener(&transaction, recipient)? {
            senders.push(sender);
        }
        let mut statement = transaction
            .prepare("SELECT message FROM messages WHERE sequence IN (SELECT MIN(sequence) FROM messages WHERE recipient=?1 AND json_extract(message, '$.kind')='request' GROUP BY sender) ORDER BY sequence")
            .map_err(database)?;
        for draft in statement
            .query_map([recipient], |row| row.get::<_, String>(0))
            .map_err(database)?
        {
            let draft: Draft =
                serde_json::from_str(&draft.map_err(database)?).map_err(io::Error::other)?;
            if draft.kind == Kind::Request
                && !senders
                    .iter()
                    .any(|sender| sender.code == draft.sender.code)
            {
                senders.push(draft.sender);
            }
        }
        let mut statement = transaction
            .prepare("SELECT party FROM request_grants WHERE recipient=?1 ORDER BY sender")
            .map_err(database)?;
        for party in statement
            .query_map([recipient], |row| row.get::<_, String>(0))
            .map_err(database)?
        {
            let party: Party =
                serde_json::from_str(&party.map_err(database)?).map_err(io::Error::other)?;
            if !senders.iter().any(|sender| sender.code == party.code) {
                senders.push(party);
            }
        }
        senders
            .into_iter()
            .map(|sender| {
                let choice = transaction
                    .query_row(
                        "SELECT allowed FROM request_grants WHERE sender=?1 AND recipient=?2",
                        params![sender.code, recipient],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(database)?;
                Ok(Requester {
                    allowed: takes(&transaction, &sender.code, recipient)?,
                    sender,
                    choice,
                })
            })
            .collect()
    }
}

fn opener(connection: &Connection, recipient: &str) -> io::Result<Option<Party>> {
    let party: Option<String> = connection
        .query_row(
            "SELECT party FROM openers WHERE recipient=?1",
            [recipient],
            |row| row.get(0),
        )
        .optional()
        .map_err(database)?;
    party
        .map(|party| serde_json::from_str(&party).map_err(io::Error::other))
        .transpose()
}
