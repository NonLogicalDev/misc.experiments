use std::path::PathBuf;

use axum::{
    body::Body,
    extract::{multipart::Field, DefaultBodyLimit, Multipart, Path, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use tokio::{
    fs::{self, File},
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use crate::{
    db::{ArchivePageRecord, ArchiveRecord, TagRecord},
    static_files,
    wacz::{self, InspectedWacz},
    AppState,
};

pub fn router(state: AppState) -> Router {
    let upload_limit = state.max_upload_bytes.min(usize::MAX as u64) as usize;

    Router::new()
        .route("/api/health", get(health))
        .route("/api/archives", get(list_archives).post(upload_archive))
        .route("/api/archives/:id", get(get_archive).delete(delete_archive))
        .route(
            "/api/archives/:id/tags",
            get(get_archive).put(update_archive_tags),
        )
        .route("/api/archives/:id/pages", get(list_archive_pages))
        .route("/api/archives/:id/file", get(serve_wacz).head(serve_wacz))
        .route("/api/archives/:id/thumbnail", get(serve_thumbnail))
        .route("/api/tags", get(list_tags).post(create_tag))
        .route(
            "/api/tags/:id",
            get(get_tag).put(update_tag).delete(delete_tag),
        )
        .route("/dev-ca.pem", get(download_dev_ca))
        .fallback(static_files::serve)
        .layer(DefaultBodyLimit::max(upload_limit))
        .with_state(state)
}

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse { ok: true })
}

async fn serve_thumbnail(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let record = state
        .db
        .get_archive(&id)?
        .ok_or_else(|| ApiError::not_found("archive not found"))?;
    if record.sha256.len() != 64 || !record.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::not_found("thumbnail not available"));
    }
    let path = state.thumbnail_dir.join(format!("{}.png", record.sha256));
    let body = fs::read(path).await.map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            ApiError::not_found("thumbnail not ready")
        } else {
            ApiError::from(err)
        }
    })?;
    let mut response = Response::new(Body::from(body));
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    Ok(response)
}

async fn list_archives(
    State(state): State<AppState>,
) -> Result<Json<Vec<ArchiveRecord>>, ApiError> {
    Ok(Json(state.db.list_archives()?))
}

async fn get_archive(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<ArchiveRecord>, ApiError> {
    let record = state
        .db
        .get_archive(&id)?
        .ok_or_else(|| ApiError::not_found("archive not found"))?;
    Ok(Json(record))
}

async fn update_archive_tags(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(payload): Json<ArchiveTagsRequest>,
) -> Result<Json<ArchiveRecord>, ApiError> {
    let mut tag_ids = payload
        .tag_ids
        .into_iter()
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
        .collect::<Vec<_>>();
    tag_ids.sort();
    tag_ids.dedup();
    let mut tag_names = payload
        .tag_names
        .into_iter()
        .map(clean_name)
        .collect::<Result<Vec<_>, _>>()?;
    tag_names.sort_by_key(|name| name.to_lowercase());
    tag_names.dedup_by(|left, right| left.eq_ignore_ascii_case(right));
    let created_at = now_timestamp()?;

    let record = state
        .db
        .update_archive_tags(&id, &tag_ids, &tag_names, &created_at)
        .map_err(ApiError::bad_request)?
        .ok_or_else(|| ApiError::not_found("archive not found"))?;
    Ok(Json(record))
}

async fn list_archive_pages(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<ArchivePageRecord>>, ApiError> {
    state
        .db
        .get_archive(&id)?
        .ok_or_else(|| ApiError::not_found("archive not found"))?;
    Ok(Json(state.db.list_archive_pages(&id)?))
}

async fn list_tags(State(state): State<AppState>) -> Result<Json<Vec<TagRecord>>, ApiError> {
    Ok(Json(state.db.list_tags()?))
}

async fn get_tag(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<TagRecord>, ApiError> {
    let record = state
        .db
        .get_tag(&id)?
        .ok_or_else(|| ApiError::not_found("tag not found"))?;
    Ok(Json(record))
}

async fn create_tag(
    State(state): State<AppState>,
    Json(payload): Json<NameRequest>,
) -> Result<(StatusCode, Json<TagRecord>), ApiError> {
    let name = clean_name(payload.name)?;
    let created_at = now_timestamp()?;
    let tag = state
        .db
        .create_tag(&Uuid::new_v4().to_string(), &name, &created_at)
        .map_err(ApiError::bad_request)?;
    Ok((StatusCode::CREATED, Json(tag)))
}

async fn update_tag(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(payload): Json<NameRequest>,
) -> Result<Json<TagRecord>, ApiError> {
    let name = clean_name(payload.name)?;
    let tag = state
        .db
        .update_tag(&id, &name)
        .map_err(ApiError::bad_request)?
        .ok_or_else(|| ApiError::not_found("tag not found"))?;
    Ok(Json(tag))
}

async fn delete_tag(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.db.delete_tag(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn upload_archive(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<ArchiveRecord>), ApiError> {
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(ApiError::bad_request)?
    {
        if field.name() == Some("file") {
            return store_uploaded_field(state, field).await;
        }
    }

    Err(ApiError::bad_request("multipart field `file` is required"))
}

async fn store_uploaded_field(
    state: AppState,
    mut field: Field<'_>,
) -> Result<(StatusCode, Json<ArchiveRecord>), ApiError> {
    let source_filename = field.file_name().unwrap_or("archive.wacz").to_owned();
    let id = Uuid::new_v4().to_string();
    let temp_path = state.archive_dir.join(format!("{id}.upload"));
    let final_name = format!("{id}.wacz");
    let final_path = state.archive_dir.join(&final_name);

    let mut file = File::create(&temp_path).await?;
    let mut hasher = Sha256::new();
    let mut size_bytes = 0_u64;

    while let Some(chunk) = field.chunk().await.map_err(ApiError::bad_request)? {
        size_bytes += chunk.len() as u64;
        if size_bytes > state.max_upload_bytes {
            let _ = fs::remove_file(&temp_path).await;
            return Err(ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "uploaded WACZ is larger than the configured limit",
            ));
        }

        hasher.update(&chunk);
        file.write_all(&chunk).await?;
    }

    if size_bytes == 0 {
        let _ = fs::remove_file(&temp_path).await;
        return Err(ApiError::bad_request("uploaded WACZ is empty"));
    }

    file.flush().await?;
    file.sync_all().await?;
    drop(file);

    fs::rename(&temp_path, &final_path).await?;

    let inspected = inspect_uploaded(final_path.clone()).await;
    let inspected = match inspected {
        Ok(inspected) => inspected,
        Err(err) => {
            let _ = fs::remove_file(&final_path).await;
            return Err(ApiError::bad_request(format!("invalid WACZ: {err}")));
        }
    };
    let pages = page_records(&inspected.pages);

    let created_at = OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .map_err(anyhow::Error::from)?;
    let title = inspected
        .title
        .filter(|title| !title.trim().is_empty())
        .unwrap_or_else(|| display_name(&source_filename));

    let record = ArchiveRecord {
        id,
        title,
        original_url: inspected.original_url,
        captured_at: inspected.captured_at,
        created_at,
        source_filename,
        file_name: final_name,
        size_bytes,
        sha256: format!("{:x}", hasher.finalize()),
        page_count: inspected.page_count,
        tags: Vec::new(),
    };

    if let Err(err) = state.db.insert_archive_with_pages(&record, &pages) {
        let _ = fs::remove_file(&final_path).await;
        return Err(ApiError::from(err));
    }

    Ok((StatusCode::CREATED, Json(record)))
}

async fn delete_archive(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let record = state
        .db
        .get_archive(&id)?
        .ok_or_else(|| ApiError::not_found("archive not found"))?;
    let archive_path = state.archive_dir.join(record.file_name);

    let _ = fs::remove_file(archive_path).await;
    state.db.delete_archive(&id)?;

    Ok(StatusCode::NO_CONTENT)
}

async fn serve_wacz(
    State(state): State<AppState>,
    Path(id): Path<String>,
    method: Method,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let record = state
        .db
        .get_archive(&id)?
        .ok_or_else(|| ApiError::not_found("archive not found"))?;
    let archive_path = state.archive_dir.join(record.file_name);
    let metadata = fs::metadata(&archive_path).await?;
    let total_len = metadata.len();
    let range = parse_range(headers.get(header::RANGE), total_len)?;

    let (status, start, end) = match range {
        Some((start, end)) => (StatusCode::PARTIAL_CONTENT, start, end),
        None => {
            if total_len == 0 {
                (StatusCode::OK, 0, 0)
            } else {
                (StatusCode::OK, 0, total_len - 1)
            }
        }
    };
    let content_len = if total_len == 0 { 0 } else { end - start + 1 };

    let body = if method == Method::HEAD || content_len == 0 {
        Body::empty()
    } else {
        let mut file = File::open(&archive_path).await?;
        file.seek(std::io::SeekFrom::Start(start)).await?;
        let stream = ReaderStream::new(file.take(content_len));
        Body::from_stream(stream)
    };

    let mut response = Response::new(body);
    *response.status_mut() = status;

    let response_headers = response.headers_mut();
    response_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    response_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/wacz"),
    );
    response_headers.insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&content_len.to_string()).expect("valid content length"),
    );
    response_headers.insert(
        header::ETAG,
        HeaderValue::from_str(&format!("\"{}\"", record.sha256)).expect("valid etag"),
    );
    response_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );

    if status == StatusCode::PARTIAL_CONTENT {
        response_headers.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes {start}-{end}/{total_len}"))
                .expect("valid content range"),
        );
    }

    Ok(response)
}

async fn download_dev_ca(State(state): State<AppState>) -> Result<Response, ApiError> {
    let ca_path = state
        .dev_ca_path
        .ok_or_else(|| ApiError::not_found("generated development CA is not enabled"))?;
    let body = fs::read(ca_path).await?;

    let mut response = Response::new(Body::from(body));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/x-pem-file"),
    );
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"web-library-dev-ca.pem\""),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));

    Ok(response)
}

async fn inspect_uploaded(path: PathBuf) -> anyhow::Result<InspectedWacz> {
    tokio::task::spawn_blocking(move || wacz::inspect_wacz(&path))
        .await
        .map_err(anyhow::Error::from)?
}

pub fn page_records(pages: &[wacz::WaczPage]) -> Vec<ArchivePageRecord> {
    pages
        .iter()
        .enumerate()
        .map(|(index, page)| ArchivePageRecord {
            ordinal: index as u64,
            url: page.url.clone(),
            title: page.title.clone(),
            captured_at: page.captured_at.clone(),
            page_type: page.page_type.clone(),
        })
        .collect()
}

fn parse_range(
    header: Option<&HeaderValue>,
    total_len: u64,
) -> Result<Option<(u64, u64)>, ApiError> {
    let Some(header) = header else {
        return Ok(None);
    };
    let header = header
        .to_str()
        .map_err(|_| ApiError::range_not_satisfiable("invalid range header"))?;

    let spec = header
        .strip_prefix("bytes=")
        .ok_or_else(|| ApiError::range_not_satisfiable("only bytes ranges are supported"))?;

    if spec.contains(',') || total_len == 0 {
        return Err(ApiError::range_not_satisfiable("range cannot be satisfied"));
    }

    let (start_raw, end_raw) = spec
        .split_once('-')
        .ok_or_else(|| ApiError::range_not_satisfiable("invalid bytes range"))?;

    let (start, end) = if start_raw.is_empty() {
        let suffix_len = end_raw
            .parse::<u64>()
            .map_err(|_| ApiError::range_not_satisfiable("invalid suffix range"))?;
        if suffix_len == 0 {
            return Err(ApiError::range_not_satisfiable("empty suffix range"));
        }
        let start = total_len.saturating_sub(suffix_len);
        (start, total_len - 1)
    } else {
        let start = start_raw
            .parse::<u64>()
            .map_err(|_| ApiError::range_not_satisfiable("invalid range start"))?;
        let end = if end_raw.is_empty() {
            total_len - 1
        } else {
            end_raw
                .parse::<u64>()
                .map_err(|_| ApiError::range_not_satisfiable("invalid range end"))?
        };
        (start, end)
    };

    if start >= total_len || end >= total_len || start > end {
        return Err(ApiError::range_not_satisfiable("range cannot be satisfied"));
    }

    Ok(Some((start, end)))
}

fn display_name(filename: &str) -> String {
    filename
        .trim()
        .trim_end_matches(".wacz")
        .replace(['_', '-'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn clean_name(name: String) -> Result<String, ApiError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(ApiError::bad_request("name is required"));
    }
    if name.len() > 80 {
        return Err(ApiError::bad_request("name must be 80 characters or fewer"));
    }
    Ok(name.to_owned())
}

fn now_timestamp() -> Result<String, ApiError> {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .map_err(anyhow::Error::from)
        .map_err(ApiError::from)
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    ok: bool,
}

#[derive(Debug, Deserialize)]
struct NameRequest {
    name: String,
}

#[derive(Debug, Deserialize)]
struct ArchiveTagsRequest {
    #[serde(default)]
    tag_ids: Vec<String>,
    #[serde(default)]
    tag_names: Vec<String>,
}

#[derive(Debug, Serialize)]
struct ErrorResponse {
    error: String,
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn bad_request(message: impl ToString) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message.to_string())
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    fn range_not_satisfiable(message: impl Into<String>) -> Self {
        Self::new(StatusCode::RANGE_NOT_SATISFIABLE, message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = Json(ErrorResponse {
            error: self.message,
        });
        (self.status, body).into_response()
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(err: anyhow::Error) -> Self {
        tracing::error!(error = ?err, "request failed");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal server error")
    }
}

impl From<std::io::Error> for ApiError {
    fn from(err: std::io::Error) -> Self {
        ApiError::from(anyhow::Error::from(err))
    }
}

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;

    use super::parse_range;

    #[test]
    fn parse_range_supports_open_ended_ranges() {
        let header = HeaderValue::from_static("bytes=10-");
        assert_eq!(parse_range(Some(&header), 100).unwrap(), Some((10, 99)));
    }

    #[test]
    fn parse_range_supports_suffix_ranges() {
        let header = HeaderValue::from_static("bytes=-25");
        assert_eq!(parse_range(Some(&header), 100).unwrap(), Some((75, 99)));
    }

    #[test]
    fn parse_range_rejects_unsatisfiable_ranges() {
        let header = HeaderValue::from_static("bytes=120-130");
        assert!(parse_range(Some(&header), 100).is_err());
    }

    #[tokio::test]
    async fn thumbnail_requires_a_known_archive_and_a_generated_file() {
        use crate::{
            db::{ArchiveRecord, Database},
            AppState,
        };
        use axum::{
            extract::{Path, State},
            http::StatusCode,
        };
        use tempfile::tempdir;

        let dir = tempdir().unwrap();
        let db = Database::open(&dir.path().join("library.db")).unwrap();
        let sha = "a".repeat(64);
        db.insert_archive(&ArchiveRecord {
            id: "archive-1".to_owned(),
            title: "Example".to_owned(),
            original_url: Some("https://example.test".to_owned()),
            captured_at: None,
            created_at: "2026-12-02T00:00:00Z".to_owned(),
            source_filename: "example.wacz".to_owned(),
            file_name: "example.wacz".to_owned(),
            size_bytes: 1,
            sha256: sha.clone(),
            page_count: 1,
            tags: Vec::new(),
        })
        .unwrap();
        let state = AppState {
            db,
            archive_dir: dir.path().to_owned(),
            thumbnail_dir: dir.path().to_owned(),
            dev_ca_path: None,
            max_upload_bytes: 100,
        };
        assert_eq!(
            super::serve_thumbnail(State(state.clone()), Path("missing".into()))
                .await
                .err()
                .unwrap()
                .status,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            super::serve_thumbnail(State(state.clone()), Path("archive-1".into()))
                .await
                .err()
                .unwrap()
                .status,
            StatusCode::NOT_FOUND
        );
        std::fs::write(dir.path().join(format!("{sha}.png")), b"image").unwrap();
        let response = super::serve_thumbnail(State(state), Path("archive-1".into()))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers().get("content-type").unwrap(), "image/png");
    }
}
