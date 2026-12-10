//! Import old correspondence as inactive history, never as delivery or grants.
use super::*;
use adroit_protocol::delegation::imported::Record;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

mod legacy;

pub(super) const SCHEMA:&str="
CREATE TABLE imported_mappings(source TEXT NOT NULL, legacy TEXT NOT NULL, code TEXT NOT NULL, PRIMARY KEY(source,legacy));
CREATE TABLE imported_records(sequence INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, key TEXT NOT NULL, at_ms INTEGER, content TEXT NOT NULL, UNIQUE(source,key));
CREATE TABLE imported_conversations(record INTEGER NOT NULL REFERENCES imported_records(sequence), code TEXT NOT NULL, PRIMARY KEY(record,code));
CREATE INDEX imported_by_conversation ON imported_conversations(code,record);
";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub source: String,
    pub conversations: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Report {
    pub inserted: u64,
    pub existing: u64,
    pub skipped: u64,
}

impl Store {
    pub fn has_imported(&self, code: &str) -> io::Result<bool> {
        self.connection()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM imported_conversations WHERE code=?1)",
                [code],
                |row| row.get(0),
            )
            .map_err(database)
    }
    pub fn import_legacy(&self, path: &Path, plan: &Plan) -> io::Result<Report> {
        if plan.source.trim().is_empty()
            || plan.source.len() > 128
            || plan.source.chars().any(char::is_control)
            || plan.conversations.is_empty()
            || plan.conversations.values().any(|code| {
                code.is_empty() || code.len() > 64 || code.chars().any(char::is_control)
            })
        {
            return Err(invalid(
                "an import needs a source name and explicit conversation mappings",
            ));
        }
        let path = std::fs::canonicalize(path)?;
        for suffix in ["-wal", "-journal"] {
            let mut sidecar = path.as_os_str().to_os_string();
            sidecar.push(suffix);
            match std::fs::symlink_metadata(Path::new(&sidecar)) {
                Ok(_) => {
                    return Err(invalid(
                        "import requires a closed, checkpointed source; stop old Adroit or export a consistent SQLite backup first",
                    ));
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        // Immutable mode also prevents SQLite from creating source-side WAL indexes.
        // The owner supplies a closed, checkpointed source, never a live database.
        let mut uri = String::from("file:");
        for byte in path.as_os_str().as_encoded_bytes() {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b':' | b'.' | b'_' | b'-') {
                uri.push(char::from(*byte));
            } else {
                use std::fmt::Write;
                write!(&mut uri, "%{byte:02X}").map_err(io::Error::other)?;
            }
        }
        uri.push_str("?immutable=1");
        let mut source = Connection::open_with_flags(
            uri,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
                | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX
                | rusqlite::OpenFlags::SQLITE_OPEN_URI,
        )
        .map_err(database)?;
        source
            .busy_timeout(Duration::from_secs(5))
            .map_err(database)?;
        let snapshot = source
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(database)?;
        let version: i64 = snapshot
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(database)?;
        if version != 12 {
            return Err(invalid(
                "legacy correspondence import requires old Adroit schema 12",
            ));
        }
        let identities = legacy::Identities::read(&snapshot)?;
        for code in plan.conversations.keys() {
            identities.by_code(code)?;
        }
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        for (legacy, code) in &plan.conversations {
            let existing: Option<String> = transaction
                .query_row(
                    "SELECT code FROM imported_mappings WHERE source=?1 AND legacy=?2",
                    params![plan.source, legacy],
                    |row| row.get(0),
                )
                .optional()
                .map_err(database)?;
            if existing.as_ref().is_some_and(|known| known != code) {
                return Err(invalid(
                    "this imported conversation already names a different current conversation",
                ));
            }
            transaction
                .execute(
                    "INSERT OR IGNORE INTO imported_mappings(source,legacy,code) VALUES(?1,?2,?3)",
                    params![plan.source, legacy, code],
                )
                .map_err(database)?;
        }
        let mut report = Report::default();
        legacy::records(&snapshot, &identities, |key, at, content, codes| {
            let mapped: std::collections::BTreeSet<&String> = codes
                .iter()
                .filter_map(|code| plan.conversations.get(code))
                .collect();
            if mapped.is_empty() {
                report.skipped += 1;
                return Ok(());
            }
            let encoded = serde_json::to_string(&content).map_err(io::Error::other)?;
            if encoded.len() > 1024 * 1024 {
                return Err(invalid("an imported correspondence record exceeds 1 MiB"));
            }
            let at = at
                .map(i64::try_from)
                .transpose()
                .map_err(|_| invalid("an imported time is too large"))?;
            let existing:Option<(i64,Option<i64>,String)>=transaction.query_row("SELECT sequence,at_ms,content FROM imported_records WHERE source=?1 AND key=?2",params![plan.source,key],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional().map_err(database)?;
            let sequence = match existing {
                Some((sequence, known_at, known)) => {
                    if known_at != at || known != encoded {
                        return Err(invalid(
                            "this source record conflicts with previously imported history",
                        ));
                    }
                    report.existing += 1;
                    sequence
                }
                None => {
                    transaction.execute("INSERT INTO imported_records(source,key,at_ms,content) VALUES(?1,?2,?3,?4)",params![plan.source,key,at,encoded]).map_err(database)?;
                    report.inserted += 1;
                    transaction.last_insert_rowid()
                }
            };
            for code in mapped {
                transaction
                    .execute(
                        "INSERT OR IGNORE INTO imported_conversations(record,code) VALUES(?1,?2)",
                        params![sequence, code],
                    )
                    .map_err(database)?;
            }
            Ok(())
        })?;
        transaction.commit().map_err(database)?;
        Ok(report)
    }

    pub fn imported_page(&self, code: &str, after: u64, limit: usize) -> io::Result<Vec<Record>> {
        let after = i64::try_from(after)
            .map_err(|_| invalid("the imported history cursor is too large"))?;
        let limit = i64::try_from(limit.min(100)).map_err(io::Error::other)?;
        let connection = self.connection()?;
        let mut statement=connection.prepare("SELECT r.sequence,r.source,r.key,r.at_ms,r.content FROM imported_records r JOIN imported_conversations c ON c.record=r.sequence WHERE c.code=?1 AND r.sequence>?2 ORDER BY r.sequence LIMIT ?3").map_err(database)?;
        let rows = statement
            .query_map(params![code, after, limit], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .map_err(database)?;
        rows.map(|row| {
            let (sequence, source, key, at, content) = row.map_err(database)?;
            Ok(Record {
                sequence: u64::try_from(sequence).map_err(io::Error::other)?,
                source,
                key,
                at: at
                    .map(u64::try_from)
                    .transpose()
                    .map_err(io::Error::other)?,
                content: serde_json::from_str(&content).map_err(io::Error::other)?,
            })
        })
        .collect()
    }
}

#[cfg(test)]
#[path = "imports/tests.rs"]
mod tests;
