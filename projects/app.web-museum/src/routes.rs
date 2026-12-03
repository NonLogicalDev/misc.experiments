use std::path::PathBuf;

use axum::{
    body::Body,
    extract::{multipart::Field, DefaultBodyLimit, Multipart, Path, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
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
    archive::{self, ArchiveFormat, ArchivePage, InspectedArchive},
    db::{ArchiveMetadataUpdate, ArchivePageRecord, ArchiveRecord, CollectionRecord, TagRecord},
    static_files, AppState,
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
        .route(
            "/api/archives/:id/metadata",
            axum::routing::put(update_archive_metadata),
        )
        .route(
            "/api/collections",
            get(list_collections).post(create_collection),
        )
        .route(
            "/api/collections/:id",
            get(get_collection)
                .put(update_collection)
                .delete(delete_collection),
        )
        .route(
            "/api/archives/:id/file",
            get(serve_archive).head(serve_archive),
        )
        .route(
            "/api/archives/:id/replay.warc",
            get(serve_archive).head(serve_archive),
        )
        .route(
            "/api/archives/:id/replay.warc.gz",
            get(serve_archive).head(serve_archive),
        )
        .route("/api/archives/:id/content", get(serve_html))
        .route("/api/archives/:id/content/*member", get(serve_html_member))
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

async fn list_collections(
    State(state): State<AppState>,
) -> Result<Json<Vec<CollectionRecord>>, ApiError> {
    Ok(Json(state.db.list_collections()?))
}

async fn create_collection(
    State(state): State<AppState>,
    Json(payload): Json<NameRequest>,
) -> Result<(StatusCode, Json<CollectionRecord>), ApiError> {
    let name = clean_name(payload.name)?;
    let collection = state
        .db
        .create_collection(&name)
        .map_err(ApiError::bad_request)?;
    Ok((StatusCode::CREATED, Json(collection)))
}

async fn get_collection(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<CollectionRecord>, ApiError> {
    let collection = state
        .db
        .get_collection(&id)?
        .ok_or_else(|| ApiError::not_found("collection not found"))?;
    Ok(Json(collection))
}

async fn update_collection(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(payload): Json<NameRequest>,
) -> Result<Json<CollectionRecord>, ApiError> {
    let name = clean_name(payload.name)?;
    let collection = state
        .db
        .update_collection(&id, &name)
        .map_err(ApiError::bad_request)?
        .ok_or_else(|| ApiError::not_found("collection not found"))?;
    Ok(Json(collection))
}

async fn delete_collection(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    if !state.db.delete_collection(&id)? {
        return Err(ApiError::not_found("collection not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn update_archive_metadata(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(payload): Json<ArchiveMetadataRequest>,
) -> Result<Json<ArchiveRecord>, ApiError> {
    if payload.summary.len() > 262_144 {
        return Err(ApiError::bad_request("summary must be 256 KiB or fewer"));
    }
    let title = payload.title.as_deref().map(str::trim);
    if title.is_some_and(|value| value.len() > 1024) {
        return Err(ApiError::bad_request("title must be 1024 bytes or fewer"));
    }
    let tag_names = payload
        .tag_names
        .into_iter()
        .map(clean_name)
        .collect::<Result<Vec<_>, _>>()?;
    let collection_names = payload
        .collection_names
        .into_iter()
        .map(clean_name)
        .collect::<Result<Vec<_>, _>>()?;
    let created_at = now_timestamp()?;
    let metadata = ArchiveMetadataUpdate {
        title,
        summary: &payload.summary,
        tag_ids: &payload.tag_ids,
        tag_names: &tag_names,
        collection_ids: &payload.collection_ids,
        collection_names: &collection_names,
        created_at: &created_at,
    };
    let archive = state
        .db
        .update_archive_metadata(&id, &metadata)
        .map_err(ApiError::bad_request)?
        .ok_or_else(|| ApiError::not_found("archive not found"))?;
    Ok(Json(archive))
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
    let format_hint = ArchiveFormat::from_filename(&source_filename).ok_or_else(|| {
        ApiError::bad_request("supported archive formats are WACZ, WARC, WARC.GZ and HTML")
    })?;
    let id = Uuid::new_v4().to_string();
    let temp_path = state.archive_dir.join(format!("{id}.upload"));
    let mut file = File::create(&temp_path).await?;
    let mut hasher = Sha256::new();
    let mut size_bytes = 0_u64;

    while let Some(chunk) = field.chunk().await.map_err(ApiError::bad_request)? {
        size_bytes += chunk.len() as u64;
        if size_bytes > state.max_upload_bytes {
            let _ = fs::remove_file(&temp_path).await;
            return Err(ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "uploaded archive is larger than the configured limit",
            ));
        }

        hasher.update(&chunk);
        file.write_all(&chunk).await?;
    }

    if size_bytes == 0 {
        let _ = fs::remove_file(&temp_path).await;
        return Err(ApiError::bad_request("uploaded archive is empty"));
    }

    file.flush().await?;
    file.sync_all().await?;
    drop(file);

    let sniff_path = temp_path.clone();
    let format = tokio::task::spawn_blocking(move || {
        archive::detect_uploaded_format(&sniff_path, format_hint)
    })
    .await
    .map_err(anyhow::Error::from)??;
    let final_name = format!("{id}.{}", format.extension());
    let final_path = state.archive_dir.join(&final_name);
    fs::rename(&temp_path, &final_path).await?;

    let inspected = inspect_uploaded(final_path.clone(), format).await;
    let inspected = match inspected {
        Ok(inspected) => inspected,
        Err(err) => {
            let _ = fs::remove_file(&final_path).await;
            return Err(ApiError::bad_request(format!("invalid archive: {err}")));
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
        original_title: None,
        original_url: inspected.original_url,
        captured_at: inspected.captured_at,
        created_at,
        source_filename,
        file_name: final_name,
        format,
        size_bytes,
        sha256: format!("{:x}", hasher.finalize()),
        page_count: inspected.page_count,
        tags: Vec::new(),
        collections: Vec::new(),
        summary: String::new(),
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

async fn serve_archive(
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
    let content_type = match record.format {
        ArchiveFormat::Wacz => "application/wacz",
        ArchiveFormat::Warc => "application/warc",
        ArchiveFormat::WarcGz => "application/gzip",
        // Raw HTML is downloaded, not served as an executable page under the
        // application's origin. The isolated /content endpoint is for replay.
        ArchiveFormat::Html => "application/octet-stream",
    };
    response_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    if record.format == ArchiveFormat::Html {
        response_headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static("attachment"),
        );
        response_headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        response_headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox; default-src 'none'"),
        );
    }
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

/// Archived HTML is untrusted. The response-level sandbox also applies when
/// this URL is opened directly, outside the application's sandboxed iframe.
async fn serve_html(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let record = state
        .db
        .get_archive(&id)?
        .ok_or_else(|| ApiError::not_found("archive not found"))?;
    if record.format != ArchiveFormat::Html {
        return Err(ApiError::not_found("HTML archive not found"));
    }
    let path = state.archive_dir.join(record.file_name);
    let inspect_path = path.clone();
    let index = tokio::task::spawn_blocking(move || archive::singlefile_zip_index(&inspect_path))
        .await
        .map_err(anyhow::Error::from)??;
    if let Some(index) = index {
        let encoded = index
            .split('/')
            .map(|segment| utf8_percent_encode(segment, NON_ALPHANUMERIC).to_string())
            .collect::<Vec<_>>()
            .join("/");
        let location = format!("/api/archives/{id}/content/{encoded}");
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::TEMPORARY_REDIRECT;
        response.headers_mut().insert(
            header::LOCATION,
            HeaderValue::from_str(&location).map_err(ApiError::bad_request)?,
        );
        return Ok(response);
    }
    let file = File::open(path).await?;
    let mut response = Response::new(Body::from_stream(ReaderStream::new(file)));
    html_response_headers(response.headers_mut());
    Ok(response)
}

async fn serve_html_member(
    State(state): State<AppState>,
    Path((id, member)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let record = state
        .db
        .get_archive(&id)?
        .ok_or_else(|| ApiError::not_found("archive not found"))?;
    if record.format != ArchiveFormat::Html || !archive::safe_zip_path(&member) {
        return Err(ApiError::not_found("archive resource not found"));
    }
    let path = state.archive_dir.join(record.file_name);
    let member_clone = member.clone();
    let bytes = tokio::task::spawn_blocking(move || {
        if archive::singlefile_zip_index(&path)?.is_none() {
            anyhow::bail!("not a compressed SingleFile archive");
        }
        archive::read_singlefile_zip_member(&path, &member_clone, 64 * 1024 * 1024)
    })
    .await
    .map_err(anyhow::Error::from)?
    .map_err(|_| ApiError::not_found("archive resource not found"))?;
    let mut response = Response::new(Body::from(bytes));
    let mime = mime_guess::from_path(&member).first_or_octet_stream();
    if mime.type_() == mime_guess::mime::TEXT && mime.subtype() == mime_guess::mime::HTML {
        html_response_headers(response.headers_mut());
    } else {
        let headers = response.headers_mut();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime.as_ref()).map_err(ApiError::bad_request)?,
        );
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, max-age=3600"),
        );
        // Resource URLs are also protected if navigated to directly.
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox; default-src 'none'"),
        );
    }
    Ok(response)
}

fn html_response_headers(headers: &mut HeaderMap) {
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(
        "sandbox; default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'none'; frame-src 'self' data: blob:; object-src 'none'; form-action 'none'; base-uri 'none'"
    ));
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

async fn inspect_uploaded(
    path: PathBuf,
    format: ArchiveFormat,
) -> anyhow::Result<InspectedArchive> {
    tokio::task::spawn_blocking(move || archive::inspect(&path, format))
        .await
        .map_err(anyhow::Error::from)?
}

pub fn page_records(pages: &[ArchivePage]) -> Vec<ArchivePageRecord> {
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
    let filename = filename.trim();
    let lower = filename.to_ascii_lowercase();
    let suffix = [".warc.gz", ".wacz", ".warc", ".html", ".htm"]
        .iter()
        .find(|suffix| lower.ends_with(**suffix))
        .map_or(0, |suffix| suffix.len());
    filename[..filename.len() - suffix]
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

#[derive(Debug, Deserialize)]
struct ArchiveMetadataRequest {
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    tag_ids: Vec<String>,
    #[serde(default)]
    tag_names: Vec<String>,
    #[serde(default)]
    collection_ids: Vec<String>,
    #[serde(default)]
    collection_names: Vec<String>,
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

    #[tokio::test]
    async fn metadata_and_collections_survive_reload_and_delete_only_unassigns() {
        use crate::{
            db::{ArchiveRecord, Database},
            AppState,
        };
        use axum::{
            body::{to_bytes, Body},
            http::{header, Request, StatusCode},
        };
        use tempfile::tempdir;
        use tower::ServiceExt;

        let dir = tempdir().unwrap();
        let db_path = dir.path().join("library.db");
        let db = Database::open(&db_path).unwrap();
        db.insert_archive(&ArchiveRecord {
            id: "archive-1".into(),
            title: "Example".into(),
            original_title: None,
            original_url: None,
            captured_at: None,
            created_at: "2026-01-01T00:00:00Z".into(),
            source_filename: "example.wacz".into(),
            file_name: "example.wacz".into(),
            format: crate::archive::ArchiveFormat::Wacz,
            size_bytes: 42,
            sha256: "abc".into(),
            page_count: 1,
            tags: Vec::new(),
            collections: Vec::new(),
            summary: String::new(),
        })
        .unwrap();
        let state = AppState {
            db,
            archive_dir: dir.path().to_owned(),
            thumbnail_dir: dir.path().to_owned(),
            dev_ca_path: None,
            max_upload_bytes: 1024 * 1024,
        };
        let app = super::router(state);
        let response = app.clone().oneshot(Request::put("/api/archives/archive-1/metadata")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r##"{"summary":"# Hello\n**world**","tag_names":["Reference"],"collection_names":["Research","Reading"]}"##)).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let value: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(value["summary"], "# Hello\n**world**");
        assert_eq!(value["tags"].as_array().unwrap().len(), 1);
        assert_eq!(value["collections"].as_array().unwrap().len(), 2);
        let collection_id = value["collections"][0]["id"].as_str().unwrap();

        let response = app
            .clone()
            .oneshot(
                Request::delete(format!("/api/collections/{collection_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        drop(app);
        let reopened = Database::open(&db_path).unwrap();
        let record = reopened.get_archive("archive-1").unwrap().unwrap();
        assert_eq!(record.summary, "# Hello\n**world**");
        assert_eq!(record.collections.len(), 1);
        assert_eq!(record.tags.len(), 1);
    }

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
    async fn html_upload_download_and_replay_preserve_bytes_and_isolate_content() {
        use crate::{db::Database, AppState};
        use axum::{
            body::{to_bytes, Body},
            http::{header, Request, StatusCode},
        };
        use tempfile::tempdir;
        use tower::ServiceExt;

        let dir = tempdir().unwrap();
        let state = AppState {
            db: Database::open(&dir.path().join("library.db")).unwrap(),
            archive_dir: dir.path().to_owned(),
            thumbnail_dir: dir.path().to_owned(),
            dev_ca_path: None,
            max_upload_bytes: 1024 * 1024,
        };
        let app = super::router(state.clone());
        let html = "<!doctype html><title>Saved page</title><body><script>location='https://evil.test'</script>hello</body>";
        let body = format!("--boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"saved.html\"\r\nContent-Type: text/html\r\n\r\n{html}\r\n--boundary--\r\n");
        let response = app
            .clone()
            .oneshot(
                Request::post("/api/archives")
                    .header(
                        header::CONTENT_TYPE,
                        "multipart/form-data; boundary=boundary",
                    )
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let value: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(value["format"], "html");
        assert_eq!(value["title"], "Saved page");
        assert_eq!(value["page_count"], 1);
        let id = value["id"].as_str().unwrap();

        let response = app
            .clone()
            .oneshot(
                Request::get(format!("/api/archives/{id}/file"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "application/octet-stream"
        );
        assert_eq!(
            response.headers()[header::CONTENT_DISPOSITION],
            "attachment"
        );
        assert_eq!(
            response.headers()[header::X_CONTENT_TYPE_OPTIONS],
            "nosniff"
        );
        assert_eq!(
            &to_bytes(response.into_body(), usize::MAX).await.unwrap()[..],
            html.as_bytes()
        );

        let response = app
            .clone()
            .oneshot(
                Request::get(format!("/api/archives/{id}/content"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.headers()[header::CONTENT_TYPE], "text/html");
        let csp = response.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(csp.contains("sandbox;"));
        assert!(csp.contains("script-src 'none'"));
        assert!(csp.contains("connect-src 'none'"));
        assert_eq!(
            &to_bytes(response.into_body(), usize::MAX).await.unwrap()[..],
            html.as_bytes()
        );

        // Reopening an existing database recovers the format from its stored extension.
        drop(app);
        drop(state);
        let db = Database::open(&dir.path().join("library.db")).unwrap();
        assert_eq!(
            serde_json::to_value(&db.list_archives().unwrap()[0]).unwrap()["format"],
            "html"
        );
    }

    #[tokio::test]
    async fn warc_upload_indexes_pages_and_replay_supports_ranges() {
        use crate::{db::Database, AppState};
        use axum::{
            body::{to_bytes, Body},
            http::{header, Request, StatusCode},
        };
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        use tempfile::tempdir;
        use tower::ServiceExt;

        let dir = tempdir().unwrap();
        let state = AppState {
            db: Database::open(&dir.path().join("library.db")).unwrap(),
            archive_dir: dir.path().to_owned(),
            thumbnail_dir: dir.path().to_owned(),
            dev_ca_path: None,
            max_upload_bytes: 1024 * 1024,
        };
        let app = super::router(state);
        let http = b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n<title>Captured</title>";
        let mut warc = format!("WARC/1.1\r\nWARC-Type: response\r\nWARC-Target-URI: https://example.test/page\r\nWARC-Date: 2026-01-02T03:04:05Z\r\nContent-Type: application/http; msgtype=response\r\nContent-Length: {}\r\n\r\n", http.len()).into_bytes();
        warc.extend_from_slice(http);
        warc.extend_from_slice(b"\r\n\r\n");
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&warc).unwrap();
        let compressed = encoder.finish().unwrap();

        for (name, bytes, expected_format) in [
            ("page.warc", warc.as_slice(), "warc"),
            ("page.warc.gz", compressed.as_slice(), "warc.gz"),
            // Some recorders produce gzip bytes with an uncompressed filename.
            ("misnamed.warc", compressed.as_slice(), "warc.gz"),
        ] {
            let mut body = format!("--boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\r\n").into_bytes();
            body.extend_from_slice(bytes);
            body.extend_from_slice(b"\r\n--boundary--\r\n");
            let response = app
                .clone()
                .oneshot(
                    Request::post("/api/archives")
                        .header(
                            header::CONTENT_TYPE,
                            "multipart/form-data; boundary=boundary",
                        )
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::CREATED);
            let value: serde_json::Value =
                serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                    .unwrap();
            assert_eq!(value["format"], expected_format);
            assert_eq!(value["title"], "Captured");
            assert_eq!(value["original_url"], "https://example.test/page");
            assert_eq!(value["page_count"], 1);
            let id = value["id"].as_str().unwrap();
            let response = app
                .clone()
                .oneshot(
                    Request::get(format!("/api/archives/{id}/replay.{expected_format}"))
                        .header(header::RANGE, "bytes=0-7")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(
                &to_bytes(response.into_body(), usize::MAX).await.unwrap()[..],
                &bytes[..8]
            );
        }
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
            original_title: None,
            original_url: Some("https://example.test".to_owned()),
            captured_at: None,
            created_at: "2026-12-02T00:00:00Z".to_owned(),
            source_filename: "example.wacz".to_owned(),
            file_name: "example.wacz".to_owned(),
            format: crate::archive::ArchiveFormat::Wacz,
            size_bytes: 1,
            sha256: sha.clone(),
            page_count: 1,
            tags: Vec::new(),
            collections: Vec::new(),
            summary: String::new(),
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
