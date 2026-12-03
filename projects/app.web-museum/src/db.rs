use std::{
    path::Path,
    sync::{Arc, Mutex},
};

use crate::archive::ArchiveFormat;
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
    pub original_title: Option<String>,
    pub original_url: Option<String>,
    pub captured_at: Option<String>,
    pub created_at: String,
    pub source_filename: String,
    pub file_name: String,
    pub format: ArchiveFormat,
    pub size_bytes: u64,
    pub sha256: String,
    pub page_count: u64,
    pub tags: Vec<TagSummary>,
    pub collections: Vec<CollectionSummary>,
    pub summary: String,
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

#[derive(Debug, Clone, Serialize)]
pub struct CollectionRecord {
    pub id: String,
    pub name: String,
    pub archive_count: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CollectionSummary {
    pub id: String,
    pub name: String,
}

pub struct ArchiveMetadataUpdate<'a> {
    pub title: Option<&'a str>,
    pub summary: &'a str,
    pub tag_ids: &'a [String],
    pub tag_names: &'a [String],
    pub collection_ids: &'a [String],
    pub collection_names: &'a [String],
    pub created_at: &'a str,
}

#[derive(Clone, Copy)]
enum MetadataKind {
    Tag,
    Collection,
}

fn replace_metadata_memberships(
    tx: &rusqlite::Transaction<'_>,
    archive_id: &str,
    kind: MetadataKind,
    ids: &[String],
    names: &[String],
    created_at: &str,
) -> anyhow::Result<()> {
    let (exists_sql, insert_sql, name_sql, delete_sql, link_sql) = match kind {
        MetadataKind::Tag => (
            "SELECT 1 FROM tags WHERE id = ?1",
            "INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?1, ?2, ?3)",
            "SELECT id FROM tags WHERE name = ?1",
            "DELETE FROM archive_tags WHERE archive_id = ?1",
            "INSERT OR IGNORE INTO archive_tags (archive_id, tag_id) VALUES (?1, ?2)",
        ),
        MetadataKind::Collection => (
            "SELECT 1 FROM collections WHERE id = ?1",
            "INSERT OR IGNORE INTO collections (id, name) VALUES (?1, ?2)",
            "SELECT id FROM collections WHERE name = ?1",
            "DELETE FROM archive_collections WHERE archive_id = ?1",
            "INSERT OR IGNORE INTO archive_collections (archive_id, collection_id) VALUES (?1, ?2)",
        ),
    };
    let mut resolved_ids = Vec::with_capacity(ids.len() + names.len());
    for id in ids {
        if tx
            .query_row(exists_sql, [id], |_| Ok(()))
            .optional()?
            .is_none()
        {
            anyhow::bail!("metadata item not found");
        }
        resolved_ids.push(id.clone());
    }
    for name in names {
        let id = Uuid::new_v4().to_string();
        match kind {
            MetadataKind::Tag => tx.execute(insert_sql, params![&id, name, created_at])?,
            MetadataKind::Collection => tx.execute(insert_sql, params![&id, name])?,
        };
        resolved_ids.push(tx.query_row(name_sql, [name], |row| row.get::<_, String>(0))?);
    }
    resolved_ids.sort();
    resolved_ids.dedup();
    tx.execute(delete_sql, [archive_id])?;
    for id in resolved_ids {
        tx.execute(link_sql, params![archive_id, id])?;
    }
    Ok(())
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
        attach_archive_metadata(&conn, &mut records)?;
        Ok(records)
    }

    /// List saved collections, including collections which currently have no archives.
    pub fn list_collections(&self) -> anyhow::Result<Vec<CollectionRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            r#"
            SELECT c.id, c.name, COUNT(ac.archive_id)
            FROM collections c
            LEFT JOIN archive_collections ac ON ac.collection_id = c.id
            GROUP BY c.id, c.name
            ORDER BY c.name COLLATE NOCASE ASC
            "#,
        )?;
        let rows = stmt.query_map([], |row| {
            let count: i64 = row.get(2)?;
            Ok(CollectionRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                archive_count: count.max(0) as u64,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(Into::into)
    }

    pub fn create_collection(&self, name: &str) -> anyhow::Result<CollectionRecord> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT OR IGNORE INTO collections (id, name) VALUES (?1, ?2)",
            params![Uuid::new_v4().to_string(), name],
        )?;
        let id: String = conn.query_row(
            "SELECT id FROM collections WHERE name = ?1",
            [name],
            |row| row.get(0),
        )?;
        collection_by_id(&conn, &id)?.ok_or_else(|| anyhow::anyhow!("failed to create collection"))
    }

    pub fn get_collection(&self, id: &str) -> anyhow::Result<Option<CollectionRecord>> {
        let conn = self.lock()?;
        collection_by_id(&conn, id)
    }

    pub fn update_collection(
        &self,
        id: &str,
        name: &str,
    ) -> anyhow::Result<Option<CollectionRecord>> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE collections SET name = ?2 WHERE id = ?1",
            params![id, name],
        )?;
        collection_by_id(&conn, id)
    }

    pub fn delete_collection(&self, id: &str) -> anyhow::Result<bool> {
        let conn = self.lock()?;
        Ok(conn.execute("DELETE FROM collections WHERE id = ?1", [id])? > 0)
    }

    /// Save one archive's summary, tags and collections as one transaction.
    pub fn update_archive_metadata(
        &self,
        archive_id: &str,
        metadata: &ArchiveMetadataUpdate<'_>,
    ) -> anyhow::Result<Option<ArchiveRecord>> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let Some(captured_title) = tx
            .query_row(
                "SELECT title FROM archives WHERE id = ?1",
                [archive_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?
        else {
            return Ok(None);
        };

        replace_metadata_memberships(
            &tx,
            archive_id,
            MetadataKind::Tag,
            metadata.tag_ids,
            metadata.tag_names,
            metadata.created_at,
        )?;

        if let Some(title) = metadata.title {
            if title.is_empty() || title == captured_title {
                tx.execute(
                    "DELETE FROM archive_title_overrides WHERE archive_id = ?1",
                    [archive_id],
                )?;
            } else {
                tx.execute(
                    "INSERT INTO archive_title_overrides (archive_id, title) VALUES (?1, ?2)
                     ON CONFLICT(archive_id) DO UPDATE SET title = excluded.title",
                    params![archive_id, title],
                )?;
            }
        }
        replace_metadata_memberships(
            &tx,
            archive_id,
            MetadataKind::Collection,
            metadata.collection_ids,
            metadata.collection_names,
            metadata.created_at,
        )?;

        if metadata.summary.trim().is_empty() {
            tx.execute(
                "DELETE FROM archive_summaries WHERE archive_id = ?1",
                [archive_id],
            )?;
        } else {
            tx.execute(
                "INSERT INTO archive_summaries (archive_id, markdown) VALUES (?1, ?2)
                 ON CONFLICT(archive_id) DO UPDATE SET markdown = excluded.markdown",
                params![archive_id, metadata.summary],
            )?;
        }
        tx.commit()?;
        drop(conn);
        self.get_archive(archive_id)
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
            attach_archive_metadata(&conn, std::slice::from_mut(record))?;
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

            CREATE TABLE IF NOT EXISTS collections (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL COLLATE NOCASE UNIQUE
            );

            CREATE TABLE IF NOT EXISTS archive_collections (
                archive_id TEXT NOT NULL,
                collection_id TEXT NOT NULL,
                PRIMARY KEY (archive_id, collection_id),
                FOREIGN KEY (archive_id) REFERENCES archives(id) ON DELETE CASCADE,
                FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_archive_collections_collection_id
            ON archive_collections(collection_id);

            CREATE TABLE IF NOT EXISTS archive_summaries (
                archive_id TEXT PRIMARY KEY,
                markdown TEXT NOT NULL,
                FOREIGN KEY (archive_id) REFERENCES archives(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS archive_title_overrides (
                archive_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                FOREIGN KEY (archive_id) REFERENCES archives(id) ON DELETE CASCADE
            );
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
    let file_name: String = row.get(6)?;
    // The stored extension is the format discriminator. Existing databases
    // contain .wacz paths and need no migration.
    let format = ArchiveFormat::from_filename(&file_name).unwrap_or(ArchiveFormat::Wacz);

    Ok(ArchiveRecord {
        id: row.get(0)?,
        title: row.get(1)?,
        original_title: None,
        original_url: row.get(2)?,
        captured_at: row.get(3)?,
        created_at: row.get(4)?,
        source_filename: row.get(5)?,
        file_name,
        format,
        size_bytes: size_bytes.max(0) as u64,
        sha256: row.get(8)?,
        page_count: page_count.max(0) as u64,
        tags: Vec::new(),
        collections: Vec::new(),
        summary: String::new(),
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

fn collection_by_id(conn: &Connection, id: &str) -> anyhow::Result<Option<CollectionRecord>> {
    conn.query_row(
        "SELECT c.id, c.name, COUNT(ac.archive_id)
         FROM collections c LEFT JOIN archive_collections ac ON ac.collection_id = c.id
         WHERE c.id = ?1 GROUP BY c.id, c.name",
        [id],
        |row| {
            let count: i64 = row.get(2)?;
            Ok(CollectionRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                archive_count: count.max(0) as u64,
            })
        },
    )
    .optional()
    .map_err(Into::into)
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

fn attach_archive_metadata(conn: &Connection, records: &mut [ArchiveRecord]) -> anyhow::Result<()> {
    if records.is_empty() {
        return Ok(());
    }
    let positions: std::collections::HashMap<_, _> = records
        .iter()
        .enumerate()
        .map(|(i, record)| (record.id.clone(), i))
        .collect();
    let placeholders = vec!["?"; records.len()].join(", ");
    let titles = format!(
        "SELECT archive_id, title FROM archive_title_overrides WHERE archive_id IN ({placeholders})"
    );
    let mut stmt = conn.prepare(&titles)?;
    let rows = stmt.query_map(
        params_from_iter(records.iter().map(|record| record.id.as_str())),
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    let mut found = Vec::new();
    for row in rows {
        found.push(row?);
    }
    for (id, title) in found {
        if let Some(index) = positions.get(&id) {
            let record = &mut records[*index];
            record.original_title = Some(std::mem::replace(&mut record.title, title));
        }
    }
    let summaries = format!(
        "SELECT archive_id, markdown FROM archive_summaries WHERE archive_id IN ({placeholders})"
    );
    let mut stmt = conn.prepare(&summaries)?;
    let rows = stmt.query_map(
        params_from_iter(records.iter().map(|record| record.id.as_str())),
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    let mut found = Vec::new();
    for row in rows {
        found.push(row?);
    }
    for (id, summary) in found {
        if let Some(index) = positions.get(&id) {
            records[*index].summary = summary;
        }
    }
    let collections = format!(
        "SELECT ac.archive_id, c.id, c.name FROM archive_collections ac
         JOIN collections c ON c.id = ac.collection_id
         WHERE ac.archive_id IN ({placeholders}) ORDER BY c.name COLLATE NOCASE"
    );
    let mut stmt = conn.prepare(&collections)?;
    let rows = stmt.query_map(
        params_from_iter(records.iter().map(|record| record.id.as_str())),
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                CollectionSummary {
                    id: row.get(1)?,
                    name: row.get(2)?,
                },
            ))
        },
    )?;
    let mut found = Vec::new();
    for row in rows {
        found.push(row?);
    }
    for (id, collection) in found {
        if let Some(index) = positions.get(&id) {
            records[*index].collections.push(collection);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::{ArchiveMetadataUpdate, ArchiveRecord, Database};

    #[test]
    fn metadata_round_trip_and_invalid_membership_is_atomic() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("library.db");
        let db = Database::open(&path).unwrap();
        let archive = ArchiveRecord {
            id: "archive-1".to_owned(),
            title: "Example".to_owned(),
            original_title: None,
            original_url: None,
            captured_at: None,
            created_at: "2026-01-01T00:00:00Z".to_owned(),
            source_filename: "example.wacz".to_owned(),
            file_name: "archive-1.wacz".to_owned(),
            format: crate::archive::ArchiveFormat::Wacz,
            size_bytes: 42,
            sha256: "abc".to_owned(),
            page_count: 1,
            tags: Vec::new(),
            collections: Vec::new(),
            summary: String::new(),
        };
        db.insert_archive(&archive).unwrap();
        let initial = db.get_archive(&archive.id).unwrap().unwrap();
        assert_eq!(initial.summary, "");
        assert!(initial.collections.is_empty());

        let saved = db
            .update_archive_metadata(
                &archive.id,
                &ArchiveMetadataUpdate {
                    title: Some("My archive"),
                    summary: "# Notes\n\nA **useful** page.",
                    tag_ids: &[],
                    tag_names: &["Research".into()],
                    collection_ids: &[],
                    collection_names: &["Design".into(), "Reading".into()],
                    created_at: "2026-01-01T00:00:00Z",
                },
            )
            .unwrap()
            .unwrap();
        assert_eq!(saved.summary, "# Notes\n\nA **useful** page.");
        assert_eq!(saved.title, "My archive");
        assert_eq!(saved.original_title.as_deref(), Some("Example"));
        assert_eq!(saved.tags.len(), 1);
        assert_eq!(saved.collections.len(), 2);
        assert_eq!(db.list_collections().unwrap()[0].archive_count, 1);
        assert!(db
            .update_archive_metadata(
                &archive.id,
                &ArchiveMetadataUpdate {
                    title: Some("should roll back"),
                    summary: "should roll back",
                    tag_ids: &["missing".into()],
                    tag_names: &[],
                    collection_ids: &[],
                    collection_names: &[],
                    created_at: "",
                }
            )
            .is_err());
        drop(db);
        let db = Database::open(&path).unwrap();
        let persisted = db.get_archive(&archive.id).unwrap().unwrap();
        assert_eq!(persisted.summary, saved.summary);
        assert_eq!(persisted.title, "My archive");
        assert_eq!(persisted.collections.len(), 2);
        assert_eq!(persisted.tags.len(), 1);
        db.update_archive_index(&archive.id, "Reindexed title", None, None, 1)
            .unwrap();
        let reindexed = db.get_archive(&archive.id).unwrap().unwrap();
        assert_eq!(reindexed.title, "My archive");
        assert_eq!(reindexed.original_title.as_deref(), Some("Reindexed title"));
        let cleared = db
            .update_archive_metadata(
                &archive.id,
                &ArchiveMetadataUpdate {
                    title: Some(""),
                    summary: "",
                    tag_ids: &[],
                    tag_names: &[],
                    collection_ids: &[],
                    collection_names: &[],
                    created_at: "",
                },
            )
            .unwrap()
            .unwrap();
        assert!(cleared.summary.is_empty());
        assert_eq!(cleared.title, "Reindexed title");
        assert!(cleared.original_title.is_none());
        assert!(cleared.tags.is_empty());
        assert!(cleared.collections.is_empty());
        db.delete_archive(&archive.id).unwrap();
        assert!(db.get_archive(&archive.id).unwrap().is_none());
        assert_eq!(db.list_collections().unwrap().len(), 2);
    }

    #[test]
    fn archive_tags_round_trip() {
        let dir = tempdir().unwrap();
        let db = Database::open(&dir.path().join("library.db")).unwrap();

        let archive = ArchiveRecord {
            id: "archive-1".to_owned(),
            title: "Codex".to_owned(),
            original_title: None,
            original_url: Some("https://developers.openai.com/codex".to_owned()),
            captured_at: None,
            created_at: "2026-05-30T00:00:00Z".to_owned(),
            source_filename: "codex.wacz".to_owned(),
            file_name: "archive-1.wacz".to_owned(),
            format: crate::archive::ArchiveFormat::Wacz,
            size_bytes: 42,
            sha256: "abc".to_owned(),
            page_count: 1,
            tags: Vec::new(),
            collections: Vec::new(),
            summary: String::new(),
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
