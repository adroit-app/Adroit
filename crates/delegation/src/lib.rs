//! Correspondence kept by a machine, not by either conversation's process.

mod family;
pub mod imports;
mod moving;
mod relay;
mod requests;
pub mod timeline;

pub use adroit_protocol::delegation::{Delivery, Draft, Handling, Kind, Message, Party, Requester};
pub use family::Kin;

use std::fs;
use std::io;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

const APPLICATION: i64 = 0x4144_4c47;
const VERSION: i64 = 7;
const SCHEMA: &str = "
CREATE TABLE messages (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    message TEXT NOT NULL,
    delivery TEXT NOT NULL,
    state TEXT GENERATED ALWAYS AS (json_extract(delivery, '$.state')) STORED
);
CREATE INDEX messages_from ON messages(sender, sequence);
CREATE INDEX messages_to ON messages(recipient, sequence);
CREATE INDEX pending_messages ON messages(recipient, state, sequence);
";

const TIMELINE_SCHEMA: &str = "
CREATE TABLE timelines (code TEXT PRIMARY KEY, state TEXT NOT NULL);
CREATE TABLE timeline_journal (sequence INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL, entry TEXT NOT NULL);
CREATE INDEX timeline_entries ON timeline_journal(code, sequence);
";

/// One private machine store. Each host opens the same database; its
/// transactions decide who may hand a message over, not a process-local lock.
pub struct Store {
    connection: Mutex<Connection>,
}

fn database(error: rusqlite::Error) -> io::Error {
    io::Error::other(error)
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

impl Store {
    /// Opens the store in its own private directory, creating it when absent.
    pub fn open(dir: &Path) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
        let path = dir.join("correspondence.sqlite3");
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        drop(options.open(&path)?);
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            let remaining = until.saturating_duration_since(Instant::now());
            match Self::open_connection(&path, remaining) {
                Err(error) if contended(&error) && Instant::now() < until => {
                    // SQLite can skip its busy handler during a lock upgrade.
                    // A fresh connection releases every initialization lock
                    // before another initializer is allowed to proceed.
                    std::thread::sleep(
                        Duration::from_millis(10)
                            .min(until.saturating_duration_since(Instant::now())),
                    );
                }
                result => return result,
            }
        }
    }

    fn open_connection(path: &Path, remaining: Duration) -> io::Result<Self> {
        let mut connection = Connection::open(path).map_err(database)?;
        connection.busy_timeout(remaining).map_err(database)?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let application: i64 = transaction
            .pragma_query_value(None, "application_id", |row| row.get(0))
            .map_err(database)?;
        let version: i64 = transaction
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(database)?;
        if (application != 0 && application != APPLICATION) || !(0..=VERSION).contains(&version) {
            return Err(invalid(
                "the correspondence database belongs to another format or a newer version",
            ));
        }
        if version == 0 {
            let occupied: bool = transaction
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%')",
                    [],
                    |row| row.get(0),
                )
                .map_err(database)?;
            if occupied {
                return Err(invalid("the database already contains another format"));
            }
            transaction.execute_batch(SCHEMA).map_err(database)?;
            transaction
                .pragma_update(None, "application_id", APPLICATION)
                .map_err(database)?;
        } else if application != APPLICATION {
            return Err(invalid("the database is not a correspondence store"));
        }
        if version < 2 {
            transaction
                .execute_batch(TIMELINE_SCHEMA)
                .map_err(database)?;
        }
        if version < 3 {
            transaction
                .execute_batch(requests::SCHEMA)
                .map_err(database)?;
        }
        if version < 4 {
            transaction.execute_batch(relay::SCHEMA).map_err(database)?;
        }
        if version < 5 {
            transaction
                .execute_batch(imports::SCHEMA)
                .map_err(database)?;
        }
        if version < 6 {
            transaction
                .execute_batch(relay::TEXT_SCHEMA)
                .map_err(database)?;
        }
        if version < 7 {
            transaction
                .execute_batch(family::SCHEMA)
                .map_err(database)?;
        }
        transaction
            .pragma_update(None, "user_version", VERSION)
            .map_err(database)?;
        transaction.commit().map_err(database)?;
        connection
            .query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0))
            .map_err(database)?;
        connection
            .pragma_update(None, "synchronous", "FULL")
            .map_err(database)?;
        // A spent initialization budget must not shorten later transactions.
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(database)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    fn connection(&self) -> io::Result<MutexGuard<'_, Connection>> {
        self.connection
            .lock()
            .map_err(|_| io::Error::other("the correspondence store lock is poisoned"))
    }

    /// Reads the current plan without replaying its full journal on each refresh.
    pub fn timeline(&self, code: &str) -> io::Result<timeline::Timeline> {
        read_timeline(&*self.connection()?, code)
    }

    pub fn timeline_entries(
        &self,
        code: &str,
    ) -> io::Result<Vec<adroit_protocol::timeline::Entry>> {
        let connection = self.connection()?;
        let mut statement = connection
            .prepare("SELECT entry FROM timeline_journal WHERE code=?1 ORDER BY sequence")
            .map_err(database)?;
        statement
            .query_map([code], |row| row.get::<_, String>(0))
            .map_err(database)?
            .map(|entry| serde_json::from_str(&entry.map_err(database)?).map_err(io::Error::other))
            .collect()
    }

    /// The materialized plan and its journal advance in one transaction.
    pub fn record_timeline(
        &self,
        code: &str,
        entry: &adroit_protocol::timeline::Entry,
    ) -> io::Result<adroit_protocol::timeline::Report> {
        if code.is_empty() || code.len() > 64 || entry.ops.is_empty() || entry.ops.len() > 256 {
            return Err(invalid(
                "a timeline update needs a conversation and between 1 and 256 operations",
            ));
        }
        let encoded = serde_json::to_string(entry).map_err(io::Error::other)?;
        if encoded.len() > 1024 * 1024 {
            return Err(invalid("a timeline update must fit within 1 MiB"));
        }
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let mut timeline = read_timeline(&transaction, code)?;
        let refused = timeline.apply(entry);
        if refused.len() == entry.ops.len() {
            return Err(invalid(&format!(
                "no timeline change could be made: {}",
                refused.join("; ")
            )));
        }
        let state = serde_json::to_string(&timeline).map_err(io::Error::other)?;
        if state.len() > 16 * 1024 * 1024 {
            return Err(invalid(
                "the timeline and its task histories must fit within 16 MiB",
            ));
        }
        transaction.execute("INSERT INTO timelines(code,state) VALUES (?1,?2) ON CONFLICT(code) DO UPDATE SET state=excluded.state", params![code,state]).map_err(database)?;
        transaction
            .execute(
                "INSERT INTO timeline_journal(code,entry) VALUES (?1,?2)",
                params![code, encoded],
            )
            .map_err(database)?;
        transaction.commit().map_err(database)?;
        drop(connection);
        Ok(adroit_protocol::timeline::Report {
            trees: timeline.trees(),
            refused,
        })
    }

    /// A repeated intent keeps its first metadata snapshot; reusing its id
    /// for different words or conversations is refused.
    pub fn append(&self, draft: Draft) -> io::Result<Message> {
        if draft.relay.is_some()
            || draft.kind == Kind::Relayed
            || draft.id.starts_with("adroit-relay:")
        {
            return Err(invalid(
                "only a window-approved proposal can create relayed correspondence",
            ));
        }
        if draft.kind == Kind::Notice {
            return Err(invalid("only the machine tells a parent of its child"));
        }
        check(&draft)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let message = append_in(&transaction, draft)?;
        transaction.commit().map_err(database)?;
        Ok(message)
    }

    /// Tells a conversation what became of what it asked the machine for,
    /// once for each id.
    pub fn tell_own(&self, draft: Draft) -> io::Result<Message> {
        if draft.kind != Kind::Notice
            || draft.relay.is_some()
            || draft.sender.code != draft.recipient.code
        {
            return Err(invalid(
                "a conversation is told of what it asked for in a notice of its own",
            ));
        }
        words(&draft)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let message = append_in(&transaction, draft)?;
        transaction.commit().map_err(database)?;
        Ok(message)
    }

    pub fn message(&self, id: &str) -> io::Result<Option<Message>> {
        read(&*self.connection()?, id)
    }

    fn next(&self, recipient: &str) -> io::Result<Option<Message>> {
        self.connection()?.query_row(
            "SELECT sequence,message,delivery,handling FROM messages WHERE recipient=?1 AND state IN ('pending','sending','uncertain') ORDER BY sequence LIMIT 1",
            [recipient], row).optional().map_err(database)?.map(decode).transpose()
    }

    fn recover(&self, recipient: &str, at: u64) -> io::Result<()> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let stranded = {
            let mut statement = transaction.prepare("SELECT sequence,message,delivery,handling FROM messages WHERE recipient=?1 AND state='sending'").map_err(database)?;
            let rows = statement.query_map([recipient], row).map_err(database)?;
            rows.map(|row| decode(row.map_err(database)?))
                .collect::<io::Result<Vec<_>>>()?
        };
        for message in stranded {
            let Delivery::Sending { host, .. } = message.delivery else {
                continue;
            };
            let delivery = Delivery::Uncertain { host, at };
            transaction
                .execute(
                    "UPDATE messages SET delivery=?1 WHERE id=?2",
                    params![
                        serde_json::to_string(&delivery).map_err(io::Error::other)?,
                        message.draft.id
                    ],
                )
                .map_err(database)?;
        }
        transaction.commit().map_err(database)
    }

    pub fn messages_of(&self, code: &str) -> io::Result<Vec<Message>> {
        self.list("SELECT sequence,message,delivery,handling FROM messages WHERE sender=?1 OR recipient=?1 ORDER BY sequence", code)
    }

    pub fn page(&self, code: &str, after: u64, limit: usize) -> io::Result<Vec<Message>> {
        let after =
            i64::try_from(after).map_err(|_| invalid("the correspondence cursor is too large"))?;
        let limit = i64::try_from(limit.min(100)).map_err(io::Error::other)?;
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT sequence,message,delivery,handling FROM messages WHERE (sender=?1 OR recipient=?1) AND sequence>?2 ORDER BY sequence LIMIT ?3").map_err(database)?;
        let rows = statement
            .query_map(params![code, after, limit], row)
            .map_err(database)?;
        rows.map(|row| decode(row.map_err(database)?)).collect()
    }

    pub fn pending(&self, recipient: &str) -> io::Result<Vec<Message>> {
        self.list("SELECT sequence,message,delivery,handling FROM messages WHERE recipient=?1 AND state='pending' ORDER BY sequence", recipient)
    }

    fn list(&self, sql: &str, code: &str) -> io::Result<Vec<Message>> {
        let connection = self.connection()?;
        let mut statement = connection.prepare(sql).map_err(database)?;
        let rows = statement.query_map([code], row).map_err(database)?;
        rows.map(|row| decode(row.map_err(database)?)).collect()
    }

    pub fn begin(&self, id: &str, host: &str, at: u64) -> io::Result<Message> {
        self.begin_with_policy(id, host, at, false)
    }

    pub fn begin_with_policy(
        &self,
        id: &str,
        host: &str,
        at: u64,
        requests_enabled: bool,
    ) -> io::Result<Message> {
        self.change(id, host, |transaction, message| match &message.delivery {
            Delivery::Pending => {
                let earlier: bool = transaction.query_row(
                    "SELECT EXISTS(SELECT 1 FROM messages WHERE recipient=?1 AND sequence<?2 AND state IN ('pending','sending','uncertain'))",
                    params![message.draft.recipient.code, i64::try_from(message.sequence).map_err(io::Error::other)?], |row| row.get(0)).map_err(database)?;
                if earlier { return Err(invalid("an earlier message still awaits delivery")); }
                let minds = requests_enabled
                    && family::minds(transaction, &message.draft.sender.code, &message.draft.recipient.code)?;
                message.handling = Some(match message.draft.kind {
                    Kind::Notice => Handling::Notice,
                    Kind::Message | Kind::Request if minds => Handling::Parent,
                    Kind::Message => Handling::Message,
                    Kind::Request if requests_enabled && requests::takes(transaction, &message.draft.sender.code, &message.draft.recipient.code)? => Handling::Work,
                    Kind::Request => Handling::Information,
                    Kind::Relayed => {
                        relay::begin_delivery(transaction, message)?;
                        Handling::UserWords
                    },
                });
                Ok(Delivery::Sending { host: host.into(), at })
            },
            Delivery::Sending { host: owner, .. } if owner == host => Ok(message.delivery.clone()),
            _ => Err(invalid("the message is not waiting for this host")),
        })
    }

    pub fn accept(
        &self,
        id: &str,
        host: &str,
        at: u64,
        native: Option<&str>,
    ) -> io::Result<Message> {
        self.change(id, host, |transaction, message| match &message.delivery {
            Delivery::Sending { host: owner, .. } if owner == host => {
                relay::receipt(transaction, message, true)?;
                Ok(Delivery::Accepted {
                    host: host.into(),
                    at,
                    native_message: native.map(str::to_string),
                })
            }
            Delivery::Accepted {
                host: owner,
                native_message,
                ..
            } if owner == host && native_message.as_deref() == native => {
                Ok(message.delivery.clone())
            }
            _ => Err(invalid(
                "the receipt does not belong to this unresolved delivery",
            )),
        })
    }

    pub fn fail(&self, id: &str, host: &str, at: u64, reason: &str) -> io::Result<Message> {
        self.change(id, host, |transaction, message| match &message.delivery {
            Delivery::Sending { host: owner, .. } if owner == host => {
                relay::receipt(transaction, message, false)?;
                Ok(Delivery::Failed {
                    host: host.into(),
                    at,
                    reason: reason.into(),
                })
            }
            _ => Err(invalid(
                "the failure does not belong to this unresolved delivery",
            )),
        })
    }

    pub fn uncertain(&self, id: &str, host: &str, at: u64) -> io::Result<Message> {
        self.change(id, host, |_, message| match &message.delivery {
            Delivery::Sending { host: owner, .. } if owner == host => Ok(Delivery::Uncertain {
                host: host.into(),
                at,
            }),
            _ => Err(invalid(
                "the unresolved delivery does not belong to this host",
            )),
        })
    }

    fn change(
        &self,
        id: &str,
        host: &str,
        next: impl FnOnce(&Connection, &mut Message) -> io::Result<Delivery>,
    ) -> io::Result<Message> {
        if host.is_empty() || host.len() > 256 {
            return Err(invalid("a delivery needs its host's identity"));
        }
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let mut message = read(&transaction, id)?
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no message has this id"))?;
        message.delivery = next(&transaction, &mut message)?;
        transaction
            .execute(
                "UPDATE messages SET delivery=?1,handling=?3 WHERE id=?2",
                params![
                    serde_json::to_string(&message.delivery).map_err(io::Error::other)?,
                    id,
                    message
                        .handling
                        .map(|value| serde_json::to_string(&value))
                        .transpose()
                        .map_err(io::Error::other)?
                ],
            )
            .map_err(database)?;
        transaction.commit().map_err(database)?;
        Ok(message)
    }
}

fn contended(error: &io::Error) -> bool {
    matches!(
        error.get_ref().and_then(|error| error.downcast_ref::<rusqlite::Error>()),
        Some(rusqlite::Error::SqliteFailure(error, _))
            if matches!(error.code, rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked)
    )
}

fn check(draft: &Draft) -> io::Result<()> {
    if draft.sender.code == draft.recipient.code {
        return Err(invalid("a message needs two different conversations"));
    }
    words(draft)
}

fn words(draft: &Draft) -> io::Result<()> {
    if draft.id.is_empty()
        || draft.id.len() > 128
        || draft.sender.code.is_empty()
        || draft.recipient.code.is_empty()
        || draft.body.trim().is_empty()
        || draft.body.len() > 1024 * 1024
    {
        return Err(invalid(
            "a message needs an id, its conversations and nonempty words within 1 MiB",
        ));
    }
    Ok(())
}

fn append_in(connection: &Connection, draft: Draft) -> io::Result<Message> {
    if let Some(existing) = read(connection, &draft.id)? {
        if existing.draft.sender.code == draft.sender.code
            && existing.draft.recipient.code == draft.recipient.code
            && existing.draft.body == draft.body
            && existing.draft.kind == draft.kind
            && existing.draft.relay == draft.relay
        {
            return Ok(existing);
        }
        return Err(invalid(
            "this message id already names different correspondence",
        ));
    }
    let delivery = Delivery::Pending;
    connection
        .execute(
            "INSERT INTO messages(id,sender,recipient,message,delivery) VALUES (?1,?2,?3,?4,?5)",
            params![
                draft.id,
                draft.sender.code,
                draft.recipient.code,
                serde_json::to_string(&draft).map_err(io::Error::other)?,
                serde_json::to_string(&delivery).map_err(io::Error::other)?
            ],
        )
        .map_err(database)?;
    let sequence = u64::try_from(connection.last_insert_rowid()).map_err(io::Error::other)?;
    Ok(Message {
        sequence,
        draft,
        delivery,
        handling: None,
    })
}

fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(i64, String, String, Option<String>)> {
    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
}

fn decode(
    (sequence, draft, delivery, handling): (i64, String, String, Option<String>),
) -> io::Result<Message> {
    Ok(Message {
        sequence: u64::try_from(sequence).map_err(io::Error::other)?,
        draft: serde_json::from_str(&draft).map_err(io::Error::other)?,
        delivery: serde_json::from_str(&delivery).map_err(io::Error::other)?,
        handling: handling
            .map(|value| serde_json::from_str(&value))
            .transpose()
            .map_err(io::Error::other)?,
    })
}

fn read(connection: &Connection, id: &str) -> io::Result<Option<Message>> {
    connection
        .query_row(
            "SELECT sequence,message,delivery,handling FROM messages WHERE id=?1",
            [id],
            row,
        )
        .optional()
        .map_err(database)?
        .map(decode)
        .transpose()
}

/// Exclusive delivery ownership for one conversation. An abandoned native
/// attempt remains uncertain when a replacement host takes over the inbox.
pub struct Inbox {
    store: Store,
    code: String,
    host: String,
    _lease: fs::File,
}

impl Inbox {
    pub fn timeline_is_empty(&self) -> io::Result<bool> {
        Ok(self.store.timeline(&self.code)?.is_empty())
    }

    pub fn timeline_is_finished(&self) -> io::Result<bool> {
        Ok(self.store.timeline(&self.code)?.is_finished())
    }

    pub fn open(dir: &Path, code: &str, host: &str, at: u64) -> io::Result<Self> {
        if code.is_empty()
            || code.len() > 64
            || !code
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        {
            return Err(invalid("an inbox needs a conversation code"));
        }
        if host.is_empty() || host.len() > 256 {
            return Err(invalid("an inbox needs its host's identity"));
        }
        let store = Store::open(dir)?;
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let lease = options.open(dir.join(format!("inbox-{code}.lock")))?;
        lease.try_lock().map_err(io::Error::other)?;
        store.recover(code, at)?;
        Ok(Self {
            store,
            code: code.into(),
            host: host.into(),
            _lease: lease,
        })
    }

    pub fn message(&self, id: &str) -> io::Result<Message> {
        self.store
            .message(id)?
            .filter(|message| message.draft.recipient.code == self.code)
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::NotFound, "this inbox has no such message")
            })
    }

    pub fn next(&self) -> io::Result<Option<Message>> {
        self.store.next(&self.code)
    }

    pub fn begin(&self, id: &str, at: u64) -> io::Result<Message> {
        self.message(id)?;
        self.store.begin(id, &self.host, at)
    }

    pub fn begin_with_policy(&self, id: &str, at: u64, enabled: bool) -> io::Result<Message> {
        self.message(id)?;
        self.store.begin_with_policy(id, &self.host, at, enabled)
    }

    pub fn begin_user_input(
        &self,
        request: u64,
        key: Option<&str>,
        text: Option<&str>,
    ) -> io::Result<u64> {
        if let Some(key) = key {
            // A retransmission keeps its original position, even in another host.
            let token = serde_json::to_string(&("direct-key", &self.code, key))?;
            self.store.begin_input(&self.code, &token, text)
        } else {
            self.store.begin_user_input(
                &self.code,
                &format!("direct:{}:{request}", self.host),
                text,
            )
        }
    }

    pub fn confirm_user_input(&self, sequence: u64) -> io::Result<()> {
        self.store.confirm_user_input(&self.code, sequence)
    }

    pub fn accept(&self, id: &str, at: u64, native: Option<&str>) -> io::Result<Message> {
        self.message(id)?;
        self.store.accept(id, &self.host, at, native)
    }

    pub fn fail(&self, id: &str, at: u64, reason: &str) -> io::Result<Message> {
        self.message(id)?;
        self.store.fail(id, &self.host, at, reason)
    }

    pub fn uncertain(&self, id: &str, at: u64) -> io::Result<Message> {
        self.message(id)?;
        self.store.uncertain(id, &self.host, at)
    }
}

fn read_timeline(connection: &Connection, code: &str) -> io::Result<timeline::Timeline> {
    let state: Option<String> = connection
        .query_row("SELECT state FROM timelines WHERE code=?1", [code], |row| {
            row.get(0)
        })
        .optional()
        .map_err(database)?;
    state
        .map(|state| serde_json::from_str(&state).map_err(io::Error::other))
        .transpose()
        .map(Option::unwrap_or_default)
}
