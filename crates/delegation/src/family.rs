//! Which conversation manages which, and what each parent was last told.
use super::*;

pub(super) const SCHEMA: &str = "
CREATE TABLE parents (child TEXT PRIMARY KEY, parent TEXT NOT NULL, party TEXT NOT NULL, told TEXT);
CREATE INDEX children_of ON parents(parent);
";

/// A child with the parent it answers to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Kin {
    pub child: String,
    pub parent: Party,
    /// How the child stood when its parent was last told of it.
    pub told: Option<String>,
}

pub(super) fn is_parent(connection: &Connection, parent: &str, child: &str) -> io::Result<bool> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM parents WHERE child=?1 AND parent=?2)",
            params![child, parent],
            |row| row.get(0),
        )
        .map_err(database)
}

/// Whether what `parent` says to `child` counts as the user's: it is its
/// parent, and the user has not refused it work there.
pub(super) fn minds(connection: &Connection, parent: &str, child: &str) -> io::Result<bool> {
    Ok(is_parent(connection, parent, child)? && requests::takes(connection, parent, child)?)
}

pub(super) fn depart(connection: &Connection, code: &str) -> io::Result<()> {
    connection
        .execute("DELETE FROM parents WHERE child=?1 OR parent=?1", [code])
        .map(|_| ())
        .map_err(database)
}

impl Store {
    /// Has `child` answer to `parent`, instead of any parent it had.
    pub fn adopt(&self, child: &str, parent: &Party) -> io::Result<()> {
        requests::pair(&parent.code, child)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let descends: bool = transaction
            .query_row(
                "WITH RECURSIVE above(code) AS (
                    SELECT parent FROM parents WHERE child=?1
                    UNION SELECT parents.parent FROM parents JOIN above ON parents.child=above.code
                 ) SELECT EXISTS(SELECT 1 FROM above WHERE code=?2)",
                params![parent.code, child],
                |row| row.get(0),
            )
            .map_err(database)?;
        if descends {
            return Err(invalid(
                "a session cannot answer to one that already answers to it",
            ));
        }
        transaction
            .execute(
                "INSERT INTO parents(child,parent,party) VALUES (?1,?2,?3)
                 ON CONFLICT(child) DO UPDATE SET
                    told=CASE WHEN parent=excluded.parent THEN told END,
                    parent=excluded.parent, party=excluded.party",
                params![
                    child,
                    parent.code,
                    serde_json::to_string(parent).map_err(io::Error::other)?
                ],
            )
            .map_err(database)?;
        transaction.commit().map_err(database)
    }

    /// Has `child` answer to the user alone.
    pub fn let_go(&self, child: &str) -> io::Result<()> {
        self.connection()?
            .execute("DELETE FROM parents WHERE child=?1", [child])
            .map(|_| ())
            .map_err(database)
    }

    pub fn parent_of(&self, child: &str) -> io::Result<Option<Party>> {
        Ok(self
            .family()?
            .into_iter()
            .find(|kin| kin.child == child)
            .map(|kin| kin.parent))
    }

    /// The children of `parent`, in the order they came to it.
    pub fn children_of(&self, parent: &str) -> io::Result<Vec<String>> {
        Ok(self
            .family()?
            .into_iter()
            .filter(|kin| kin.parent.code == parent)
            .map(|kin| kin.child)
            .collect())
    }

    pub fn family(&self) -> io::Result<Vec<Kin>> {
        let connection = self.connection()?;
        let mut statement = connection
            .prepare("SELECT child,party,told FROM parents ORDER BY rowid")
            .map_err(database)?;
        statement
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(database)?
            .map(|row| {
                let (child, parent, told) = row.map_err(database)?;
                Ok(Kin {
                    child,
                    parent: serde_json::from_str(&parent).map_err(io::Error::other)?,
                    told,
                })
            })
            .collect()
    }

    /// Whether what `parent` says to `child` counts as the user's.
    pub fn minds(&self, parent: &str, child: &str) -> io::Result<bool> {
        minds(&*self.connection()?, parent, child)
    }

    /// Whether `parent` has taken in all it was told of `child`.
    pub fn heard(&self, parent: &str, child: &str) -> io::Result<bool> {
        self.connection()?
            .query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM messages WHERE sender=?1 AND recipient=?2 AND state IN ('pending','sending') AND json_extract(message,'$.kind')='notice')",
                params![child, parent],
                |row| row.get(0),
            )
            .map_err(database)
    }

    /// Tells a parent how its child stands, named by `told`; none when it was
    /// told that already or is no longer its parent. A parent that has yet to
    /// take in earlier news of the same child is told the latest instead.
    pub fn notify(&self, draft: Draft, told: &str) -> io::Result<Option<Message>> {
        if draft.kind != Kind::Notice || draft.relay.is_some() {
            return Err(invalid("a parent is told of its child in a notice"));
        }
        check(&draft)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let changed = transaction
            .execute(
                "UPDATE parents SET told=?3 WHERE child=?1 AND parent=?2 AND told IS NOT ?3",
                params![draft.sender.code, draft.recipient.code, told],
            )
            .map_err(database)?;
        if changed == 0 {
            return Ok(None);
        }
        let waiting: Option<String> = transaction
            .query_row(
                "SELECT id FROM messages WHERE sender=?1 AND recipient=?2 AND state='pending' AND json_extract(message,'$.kind')='notice' ORDER BY sequence LIMIT 1",
                params![draft.sender.code, draft.recipient.code],
                |row| row.get(0),
            )
            .optional()
            .map_err(database)?;
        let message = match waiting {
            // Rewritten where it stands: the receiving host may have read its
            // id already, and would fail on one that is gone.
            Some(id) => {
                let draft = Draft {
                    id: id.clone(),
                    ..draft
                };
                transaction
                    .execute(
                        "UPDATE messages SET message=?2 WHERE id=?1",
                        params![id, serde_json::to_string(&draft).map_err(io::Error::other)?],
                    )
                    .map_err(database)?;
                read(&transaction, &id)?
                    .ok_or_else(|| io::Error::other("the rewritten notice is gone"))?
            }
            None => append_in(&transaction, draft)?,
        };
        transaction.commit().map_err(database)?;
        Ok(Some(message))
    }
}
