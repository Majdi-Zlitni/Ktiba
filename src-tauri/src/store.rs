use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::time::Duration;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Document {
    pub content: String,
    pub revision: i64,
}

pub struct Store {
    connection: Connection,
}

impl Store {
    pub fn new(connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=FULL;
             CREATE TABLE IF NOT EXISTS scratch_document (
                 id INTEGER PRIMARY KEY CHECK (id = 1),
                 content TEXT NOT NULL,
                 revision INTEGER NOT NULL
             );
             INSERT OR IGNORE INTO scratch_document (id, content, revision) VALUES (1, '', 0);
             CREATE TABLE IF NOT EXISTS workspace (
                 id INTEGER PRIMARY KEY CHECK (id = 1),
                 content TEXT NOT NULL,
                 revision INTEGER NOT NULL
             );",
        )?;
        let legacy: String = connection.query_row(
            "SELECT content FROM scratch_document WHERE id = 1",
            [],
            |row| row.get(0),
        )?;
        let session = serde_json::json!({
            "version": 1,
            "tabs": [{ "id": "initial", "name": "Untitled 1", "content": legacy, "cursor": 0 }],
            "activeId": "initial",
            "mru": ["initial"],
            "closed": [],
            "nextNumber": 2
        });
        connection.execute(
            "INSERT OR IGNORE INTO workspace (id, content, revision) VALUES (1, ?1, 0)",
            [session.to_string()],
        )?;
        Ok(Self { connection })
    }

    pub fn load(&self) -> rusqlite::Result<Document> {
        self.connection.query_row(
            "SELECT content, revision FROM scratch_document WHERE id = 1",
            [],
            |row| {
                Ok(Document {
                    content: row.get(0)?,
                    revision: row.get(1)?,
                })
            },
        )
    }

    pub fn save(&self, content: &str, revision: i64) -> rusqlite::Result<Option<i64>> {
        self.connection
            .query_row(
                "UPDATE scratch_document SET content = ?1, revision = revision + 1
                 WHERE id = 1 AND revision = ?2 RETURNING revision",
                params![content, revision],
                |row| row.get(0),
            )
            .optional()
    }

    pub fn load_workspace(&self) -> rusqlite::Result<Document> {
        self.connection.query_row(
            "SELECT content, revision FROM workspace WHERE id = 1",
            [],
            |row| {
                Ok(Document {
                    content: row.get(0)?,
                    revision: row.get(1)?,
                })
            },
        )
    }

    pub fn save_workspace(&self, content: &str, revision: i64) -> rusqlite::Result<Option<i64>> {
        self.connection
            .query_row(
                "UPDATE workspace SET content = ?1, revision = revision + 1
             WHERE id = 1 AND revision = ?2 RETURNING revision",
                params![content, revision],
                |row| row.get(0),
            )
            .optional()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_recovers_exact_text() {
        let store = Store::new(Connection::open_in_memory().unwrap()).unwrap();
        assert_eq!(
            store.load().unwrap(),
            Document {
                content: String::new(),
                revision: 0
            }
        );
        assert_eq!(store.save("مرحبا\n# Hello\r\n", 0).unwrap(), Some(1));
        assert_eq!(
            store.load().unwrap(),
            Document {
                content: "مرحبا\n# Hello\r\n".into(),
                revision: 1
            }
        );
    }

    #[test]
    fn stale_writer_cannot_overwrite_document() {
        let store = Store::new(Connection::open_in_memory().unwrap()).unwrap();
        assert_eq!(store.save("first", 0).unwrap(), Some(1));
        assert_eq!(store.save("stale", 0).unwrap(), None);
        assert_eq!(store.load().unwrap().content, "first");
    }

    #[test]
    fn migration_preserves_legacy_text_and_existing_workspace() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE scratch_document (id INTEGER PRIMARY KEY, content TEXT NOT NULL, revision INTEGER NOT NULL); INSERT INTO scratch_document VALUES (1, 'legacy', 3);").unwrap();
        let store = Store::new(connection).unwrap();
        let document = store.load_workspace().unwrap();
        let value: serde_json::Value = serde_json::from_str(&document.content).unwrap();
        assert_eq!(value["tabs"][0]["content"], "legacy");
        assert_eq!(store.save_workspace("{\"test\":true}", 0).unwrap(), Some(1));
        assert_eq!(store.save_workspace("stale", 0).unwrap(), None);
        assert_eq!(store.load_workspace().unwrap().content, "{\"test\":true}");
        assert_eq!(store.load().unwrap().content, "legacy");
    }
}
