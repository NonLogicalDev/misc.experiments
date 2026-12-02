use std::{
    path::Path,
    sync::{Arc, Mutex},
};

use anyhow::Context;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde::Serialize;
use uuid::Uuid;

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ArchiveRecord {
    pub id: String,
    pub title: String,
    pub original_url: Option<String>,
    pub captured_at: Option<String>,
    pub created_at: String,
    pub source_filename: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub sha256: String,
    pub page_count: u64,
    pub tags: Vec<TagSummary>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ArchivePageRecord {
    pub ordinal: u64,
    pub url: String,
    pub title: Option<String>,
    pub captured_at: Option<String>,
    pub page_type: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TagRecord {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub archive_count: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct TagSummary {
    pub id: String,
    pub name: String,
}

impl Database {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let conn = Connection::open(path).with_context(|| format!("open {}", path.display()))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;

        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.migrate()?;
        Ok(db)
    }

    pub fn insert_archive(&self, record: &ArchiveRecord) -> anyhow::Result<()> {
        let conn = self.lock()?;
        conn.execute(
            r#"
            INSERT INTO archives (
                id, title, original_url, captured_at, created_at, source_filename,
                file_name, size_bytes, sha256, page_count
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            "#,
            params![
                &record.id,
                &record.title,
                &record.original_url,
                &record.captured_at,
                &record.created_at,
                &record.source_filename,
                &record.file_name,
                record.size_bytes as i64,
                &record.sha256,
                record.page_count as i64,
            ],
        )?;
        Ok(())
    }

    pub fn insert_archive_with_pages(
        &self,
        record: &ArchiveRecord,
        pages: &[ArchivePageRecord],
    ) -> anyhow::Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        tx.execute(
            r#"
            INSERT INTO archives (
                id, title, original_url, captured_at, created_at, source_filename,
                file_name, size_bytes, sha256, page_count
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            "#,
            params![
                &record.id,
                &record.title,
                &record.original_url,
                &record.captured_at,
                &record.created_at,
                &record.source_filename,
                &record.file_name,
                record.size_bytes as i64,
                &record.sha256,
                record.page_count as i64,
            ],
        )?;

        {
            let mut stmt = tx.prepare(
                r#"
                INSERT INTO archive_pages (
                    archive_id, ordinal, url, title, captured_at, page_type
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                "#,
            )?;

            for page in pages {
                stmt.execute(params![
                    &record.id,
                    page.ordinal as i64,
                    &page.url,
                    &page.title,
                    &page.captured_at,
                    &page.page_type,
                ])?;
            }
        }

        tx.commit()?;
        Ok(())
    }

    pub fn update_archive_index(
        &self,
        id: &str,
        title: &str,
        original_url: Option<&str>,
        captured_at: Option<&str>,
        page_count: u64,
    ) -> anyhow::Result<()> {
        let conn = self.lock()?;
        conn.execute(
            r#"
            UPDATE archives
            SET title = ?2,
                original_url = ?3,
                captured_at = ?4,
                page_count = ?5
            WHERE id = ?1
            "#,
            params![id, title, original_url, captured_at, page_count as i64,],
        )?;
        Ok(())
    }

    pub fn replace_archive_pages(
        &self,
        archive_id: &str,
        pages: &[ArchivePageRecord],
    ) -> anyhow::Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM archive_pages WHERE archive_id = ?1",
            [archive_id],
        )?;

        {
            let mut stmt = tx.prepare(
                r#"
                INSERT INTO archive_pages (
                    archive_id, ordinal, url, title, captured_at, page_type
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                "#,
            )?;

            for page in pages {
                stmt.execute(params![
                    archive_id,
                    page.ordinal as i64,
                    &page.url,
                    &page.title,
                    &page.captured_at,
                    &page.page_type,
                ])?;
            }
        }

        tx.commit()?;
        Ok(())
    }

    pub fn list_archives(&self) -> anyhow::Result<Vec<ArchiveRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            r#"
            SELECT a.id, a.title, a.original_url, a.captured_at, a.created_at,
                   a.source_filename, a.file_name, a.size_bytes, a.sha256,
                   a.page_count
            FROM archives a
            ORDER BY a.created_at DESC
            "#,
        )?;

        let rows = stmt.query_map([], map_archive_record)?;
        let mut records = Vec::new();
        for row in rows {
            records.push(row?);
        }
        attach_archive_tags(&conn, &mut records)?;
        Ok(records)
    }

    pub fn list_tags(&self) -> anyhow::Result<Vec<TagRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            r#"
            SELECT t.id, t.name, t.created_at, COUNT(at.archive_id)
            FROM tags t
            LEFT JOIN archive_tags at ON at.tag_id = t.id
            GROUP BY t.id, t.name, t.created_at
            ORDER BY t.name COLLATE NOCASE ASC
            "#,
        )?;

        let rows = stmt.query_map([], map_tag_record)?;
        let mut records = Vec::new();
        for row in rows {
            records.push(row?);
        }
        Ok(records)
    }

    pub fn create_tag(&self, id: &str, name: &str, created_at: &str) -> anyhow::Result<TagRecord> {
        let conn = self.lock()?;
        conn.execute(
            r#"
            INSERT OR IGNORE INTO tags (id, name, created_at)
            VALUES (?1, ?2, ?3)
            "#,
            params![id, name, created_at],
        )?;
        tag_by_name(&conn, name)?.ok_or_else(|| anyhow::anyhow!("failed to create tag"))
    }

    pub fn update_tag(&self, id: &str, name: &str) -> anyhow::Result<Option<TagRecord>> {
        let conn = self.lock()?;
        conn.execute(
            r#"
            UPDATE tags
            SET name = ?2
            WHERE id = ?1
            "#,
            params![id, name],
        )?;
        tag_by_id(&conn, id)
    }

    pub fn get_tag(&self, id: &str) -> anyhow::Result<Option<TagRecord>> {
        let conn = self.lock()?;
        tag_by_id(&conn, id)
    }

    pub fn delete_tag(&self, id: &str) -> anyhow::Result<()> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM archive_tags WHERE tag_id = ?1", [id])?;
        conn.execute("DELETE FROM tags WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn update_archive_tags(
        &self,
        archive_id: &str,
        tag_ids: &[String],
        tag_names: &[String],
        created_at: &str,
    ) -> anyhow::Result<Option<ArchiveRecord>> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;

        let archive_exists = tx
            .query_row("SELECT 1 FROM archives WHERE id = ?1", [archive_id], |_| {
                Ok(())
            })
            .optional()?
            .is_some();
        if !archive_exists {
            tx.rollback()?;
            return Ok(None);
        }

        let mut resolved_tag_ids = Vec::with_capacity(tag_ids.len() + tag_names.len());

        for tag_id in tag_ids {
            let exists = tx
                .query_row("SELECT 1 FROM tags WHERE id = ?1", [tag_id], |_| Ok(()))
                .optional()?
                .is_some();
            if !exists {
                return Err(anyhow::anyhow!("tag not found"));
            }
            resolved_tag_ids.push(tag_id.clone());
        }

        for tag_name in tag_names {
            let id = Uuid::new_v4().to_string();
            tx.execute(
                r#"
                INSERT OR IGNORE INTO tags (id, name, created_at)
                VALUES (?1, ?2, ?3)
                "#,
                params![&id, tag_name, created_at],
            )?;
            let tag_id =
                tx.query_row("SELECT id FROM tags WHERE name = ?1", [tag_name], |row| {
                    row.get::<_, String>(0)
                })?;
            resolved_tag_ids.push(tag_id);
        }
        resolved_tag_ids.sort();
        resolved_tag_ids.dedup();

        tx.execute(
            "DELETE FROM archive_tags WHERE archive_id = ?1",
            [archive_id],
        )?;
        {
            let mut stmt = tx.prepare(
                r#"
                INSERT OR IGNORE INTO archive_tags (archive_id, tag_id)
                VALUES (?1, ?2)
                "#,
            )?;
            for tag_id in resolved_tag_ids {
                stmt.execute(params![archive_id, tag_id])?;
            }
        }
        tx.commit()?;
        drop(conn);

        self.get_archive(archive_id)
    }

    pub fn list_archive_pages(&self, archive_id: &str) -> anyhow::Result<Vec<ArchivePageRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            r#"
            SELECT ordinal, url, title, captured_at, page_type
            FROM archive_pages
            WHERE archive_id = ?1
            ORDER BY ordinal ASC
            "#,
        )?;

        let rows = stmt.query_map([archive_id], map_archive_page_record)?;
        let mut records = Vec::new();
        for row in rows {
            records.push(row?);
        }
        Ok(records)
    }

    pub fn get_archive(&self, id: &str) -> anyhow::Result<Option<ArchiveRecord>> {
        let conn = self.lock()?;
        let mut record = conn
            .query_row(
                r#"
            SELECT a.id, a.title, a.original_url, a.captured_at, a.created_at,
                   a.source_filename, a.file_name, a.size_bytes, a.sha256,
                   a.page_count
            FROM archives a
            WHERE a.id = ?1
            "#,
                [id],
                map_archive_record,
            )
            .optional()?;

        if let Some(record) = record.as_mut() {
            attach_archive_tags(&conn, std::slice::from_mut(record))?;
        }

        Ok(record)
    }

    pub fn delete_archive(&self, id: &str) -> anyhow::Result<()> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM archive_tags WHERE archive_id = ?1", [id])?;
        conn.execute("DELETE FROM archive_pages WHERE archive_id = ?1", [id])?;
        conn.execute("DELETE FROM archives WHERE id = ?1", [id])?;
        Ok(())
    }

    fn migrate(&self) -> anyhow::Result<()> {
        let conn = self.lock()?;
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS archives (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                original_url TEXT,
                captured_at TEXT,
                created_at TEXT NOT NULL,
                source_filename TEXT NOT NULL,
                file_name TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                page_count INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tags (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS archive_tags (
                archive_id TEXT NOT NULL,
                tag_id TEXT NOT NULL,
                PRIMARY KEY (archive_id, tag_id),
                FOREIGN KEY (archive_id) REFERENCES archives(id) ON DELETE CASCADE,
                FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_archives_created_at
            ON archives(created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_archives_sha256
            ON archives(sha256);

            CREATE INDEX IF NOT EXISTS idx_archive_tags_archive_id
            ON archive_tags(archive_id);

            CREATE INDEX IF NOT EXISTS idx_archive_tags_tag_id
            ON archive_tags(tag_id);

            CREATE TABLE IF NOT EXISTS archive_pages (
                archive_id TEXT NOT NULL,
                ordinal INTEGER NOT NULL,
                url TEXT NOT NULL,
                title TEXT,
                captured_at TEXT,
                page_type TEXT NOT NULL,
                PRIMARY KEY (archive_id, ordinal),
                FOREIGN KEY (archive_id) REFERENCES archives(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_archive_pages_archive_id
            ON archive_pages(archive_id);

            CREATE INDEX IF NOT EXISTS idx_archive_pages_url
            ON archive_pages(url);
            "#,
        )?;
        Ok(())
    }

    fn lock(&self) -> anyhow::Result<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| anyhow::anyhow!("database lock poisoned"))
    }
}

fn map_archive_record(row: &Row<'_>) -> rusqlite::Result<ArchiveRecord> {
    let size_bytes: i64 = row.get(7)?;
    let page_count: i64 = row.get(9)?;

    Ok(ArchiveRecord {
        id: row.get(0)?,
        title: row.get(1)?,
        original_url: row.get(2)?,
        captured_at: row.get(3)?,
        created_at: row.get(4)?,
        source_filename: row.get(5)?,
        file_name: row.get(6)?,
        size_bytes: size_bytes.max(0) as u64,
        sha256: row.get(8)?,
        page_count: page_count.max(0) as u64,
        tags: Vec::new(),
    })
}

fn map_archive_page_record(row: &Row<'_>) -> rusqlite::Result<ArchivePageRecord> {
    let ordinal: i64 = row.get(0)?;

    Ok(ArchivePageRecord {
        ordinal: ordinal.max(0) as u64,
        url: row.get(1)?,
        title: row.get(2)?,
        captured_at: row.get(3)?,
        page_type: row.get(4)?,
    })
}

fn map_tag_record(row: &Row<'_>) -> rusqlite::Result<TagRecord> {
    let archive_count: i64 = row.get(3)?;

    Ok(TagRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        created_at: row.get(2)?,
        archive_count: archive_count.max(0) as u64,
    })
}

fn tag_by_id(conn: &Connection, id: &str) -> anyhow::Result<Option<TagRecord>> {
    conn.query_row(
        r#"
        SELECT t.id, t.name, t.created_at, COUNT(at.archive_id)
        FROM tags t
        LEFT JOIN archive_tags at ON at.tag_id = t.id
        WHERE t.id = ?1
        GROUP BY t.id, t.name, t.created_at
        "#,
        [id],
        map_tag_record,
    )
    .optional()
    .map_err(Into::into)
}

fn tag_by_name(conn: &Connection, name: &str) -> anyhow::Result<Option<TagRecord>> {
    conn.query_row(
        r#"
        SELECT t.id, t.name, t.created_at, COUNT(at.archive_id)
        FROM tags t
        LEFT JOIN archive_tags at ON at.tag_id = t.id
        WHERE t.name = ?1
        GROUP BY t.id, t.name, t.created_at
        "#,
        [name],
        map_tag_record,
    )
    .optional()
    .map_err(Into::into)
}

fn attach_archive_tags(conn: &Connection, records: &mut [ArchiveRecord]) -> anyhow::Result<()> {
    if records.is_empty() {
        return Ok(());
    }

    let mut archive_positions = std::collections::HashMap::new();
    for (index, record) in records.iter_mut().enumerate() {
        record.tags.clear();
        archive_positions.insert(record.id.clone(), index);
    }

    let placeholders = vec!["?"; records.len()].join(", ");
    let query = format!(
        r#"
        SELECT at.archive_id, t.id, t.name
        FROM tags t
        JOIN archive_tags at ON at.tag_id = t.id
        WHERE at.archive_id IN ({placeholders})
        ORDER BY t.name COLLATE NOCASE ASC
        "#
    );
    let mut stmt = conn.prepare(&query)?;
    let rows = stmt.query_map(
        params_from_iter(records.iter().map(|record| record.id.as_str())),
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                TagSummary {
                    id: row.get(1)?,
                    name: row.get(2)?,
                },
            ))
        },
    )?;

    for row in rows {
        let (archive_id, tag) = row?;
        if let Some(index) = archive_positions.get(&archive_id).copied() {
            records[index].tags.push(tag);
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::{ArchiveRecord, Database};

    #[test]
    fn archive_tags_round_trip() {
        let dir = tempdir().unwrap();
        let db = Database::open(&dir.path().join("library.db")).unwrap();

        let archive = ArchiveRecord {
            id: "archive-1".to_owned(),
            title: "Codex".to_owned(),
            original_url: Some("https://developers.openai.com/codex".to_owned()),
            captured_at: None,
            created_at: "2026-05-30T00:00:00Z".to_owned(),
            source_filename: "codex.wacz".to_owned(),
            file_name: "archive-1.wacz".to_owned(),
            size_bytes: 42,
            sha256: "abc".to_owned(),
            page_count: 1,
            tags: Vec::new(),
        };

        db.insert_archive(&archive).unwrap();
        let updated = db
            .update_archive_tags(
                &archive.id,
                &[],
                &["OpenAI".to_owned()],
                "2026-05-30T00:00:00Z",
            )
            .unwrap()
            .unwrap();

        assert_eq!(updated.tags.len(), 1);
        assert_eq!(updated.tags[0].name, "OpenAI");
        assert_eq!(db.list_tags().unwrap()[0].archive_count, 1);
    }
}
