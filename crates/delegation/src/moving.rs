//! A conversation leaving for another environment's store: its task timeline
//! and the history imported for it go along; its correspondence stays.
use super::*;

/// The host a delivery that no host will make is failed in the name of.
const NO_HOST: &str = "adroit";

impl Store {
    /// Whether anything here names `code`: a message, a proposal, a work
    /// grant, a timeline or imported history.
    pub fn knows(&self, code: &str) -> io::Result<bool> {
        self.connection()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE sender=?1 OR recipient=?1)
                 OR EXISTS(SELECT 1 FROM relays WHERE proposer=?1)
                 OR EXISTS(SELECT 1 FROM relay_recipients WHERE code=?1)
                 OR EXISTS(SELECT 1 FROM openers WHERE sender=?1 OR recipient=?1)
                 OR EXISTS(SELECT 1 FROM parents WHERE child=?1 OR parent=?1)
                 OR EXISTS(SELECT 1 FROM request_grants WHERE sender=?1 OR recipient=?1)
                 OR EXISTS(SELECT 1 FROM timelines WHERE code=?1)
                 OR EXISTS(SELECT 1 FROM imported_conversations WHERE code=?1)
                 OR EXISTS(SELECT 1 FROM imported_mappings WHERE code=?1)",
                [code],
                |row| row.get(0),
            )
            .map_err(database)
    }

    /// Whether a host is handing a message to `code` over now.
    pub fn delivering_to(&self, code: &str) -> io::Result<bool> {
        self.connection()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE recipient=?1 AND state='sending')",
                [code],
                |row| row.get(0),
            )
            .map_err(database)
    }

    /// Carries the timeline of `code`, and the history imported for it, into
    /// `to` under `to_code`. Carrying it again once it is there changes
    /// nothing, so an interrupted move can be finished by doing it over. When
    /// the conversation went on in `to` after it left here, `newer` is false
    /// and the timeline kept there stays.
    pub fn move_timeline(
        &self,
        to: &Store,
        code: &str,
        to_code: &str,
        newer: bool,
    ) -> io::Result<()> {
        let (state, journal, imported, mappings) = {
            let connection = self.connection()?;
            let state: Option<String> = connection
                .query_row("SELECT state FROM timelines WHERE code=?1", [code], |row| {
                    row.get(0)
                })
                .optional()
                .map_err(database)?;
            let journal = strings(
                &connection,
                "SELECT entry FROM timeline_journal WHERE code=?1 ORDER BY sequence",
                code,
            )?;
            let mut statement = connection
                .prepare("SELECT r.source,r.key,r.at_ms,r.content FROM imported_records r JOIN imported_conversations c ON c.record=r.sequence WHERE c.code=?1 ORDER BY r.sequence")
                .map_err(database)?;
            let imported = statement
                .query_map([code], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })
                .map_err(database)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database)?;
            let mut statement = connection
                .prepare("SELECT source,legacy FROM imported_mappings WHERE code=?1")
                .map_err(database)?;
            let mappings = statement
                .query_map([code], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(database)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(database)?;
            (state, journal, imported, mappings)
        };
        {
            let mut connection = to.connection()?;
            let transaction = connection
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(database)?;
            // The other store can keep an older timeline of the same
            // conversation, from before it left there; only the same plan
            // tells that this one was carried already.
            let kept: Option<String> = transaction
                .query_row(
                    "SELECT state FROM timelines WHERE code=?1",
                    [to_code],
                    |row| row.get(0),
                )
                .optional()
                .map_err(database)?;
            if let Some(state) = state
                .as_ref()
                .filter(|state| newer && kept.as_ref() != Some(*state))
            {
                transaction
                    .execute(
                        "INSERT OR REPLACE INTO timelines(code,state) VALUES (?1,?2)",
                        params![to_code, state],
                    )
                    .map_err(database)?;
                for entry in &journal {
                    transaction
                        .execute(
                            "INSERT INTO timeline_journal(code,entry) VALUES (?1,?2)",
                            params![to_code, entry],
                        )
                        .map_err(database)?;
                }
            }
            for (source, key, at, content) in &imported {
                transaction
                    .execute(
                        "INSERT OR IGNORE INTO imported_records(source,key,at_ms,content) VALUES (?1,?2,?3,?4)",
                        params![source, key, at, content],
                    )
                    .map_err(database)?;
                transaction
                    .execute(
                        "INSERT OR IGNORE INTO imported_conversations(record,code) SELECT sequence,?3 FROM imported_records WHERE source=?1 AND key=?2",
                        params![source, key, to_code],
                    )
                    .map_err(database)?;
            }
            for (source, legacy) in &mappings {
                transaction
                    .execute(
                        "INSERT OR IGNORE INTO imported_mappings(source,legacy,code) VALUES (?1,?2,?3)",
                        params![source, legacy, to_code],
                    )
                    .map_err(database)?;
            }
            transaction.commit().map_err(database)?;
        }
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        for sql in [
            "DELETE FROM timelines WHERE code=?1",
            "DELETE FROM timeline_journal WHERE code=?1",
            "DELETE FROM imported_conversations WHERE code=?1",
            "DELETE FROM imported_mappings WHERE code=?1",
        ] {
            transaction.execute(sql, [code]).map_err(database)?;
        }
        transaction.commit().map_err(database)
    }

    /// Settles what waits here for `code`, which has left for another
    /// store: each message not yet handed over fails with `reason`, and a
    /// proposal to it alone is declined. It leaves its parent and children. A proposal to others too stays for
    /// the user to send to them.
    pub fn settle_departed(&self, code: &str, at: u64, reason: &str) -> io::Result<()> {
        let failed = serde_json::to_string(&Delivery::Failed {
            host: NO_HOST.into(),
            at,
            reason: reason.into(),
        })
        .map_err(io::Error::other)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        transaction
            .execute(
                "UPDATE messages SET delivery=?2 WHERE recipient=?1 AND state='pending'",
                params![code, failed],
            )
            .map_err(database)?;
        family::depart(&transaction, code)?;
        let alone = strings(
            &transaction,
            "SELECT r.id FROM relays r WHERE r.state='pending' AND EXISTS(SELECT 1 FROM relay_recipients WHERE relay=r.id AND code=?1) AND NOT EXISTS(SELECT 1 FROM relay_recipients WHERE relay=r.id AND code<>?1)",
            code,
        )?;
        transaction.commit().map_err(database)?;
        drop(connection);
        for id in alone {
            self.decline_relay(&id, at)?;
        }
        Ok(())
    }
}

fn strings(connection: &Connection, sql: &str, code: &str) -> io::Result<Vec<String>> {
    let mut statement = connection.prepare(sql).map_err(database)?;
    statement
        .query_map([code], |row| row.get::<_, String>(0))
        .map_err(database)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(database)
}
