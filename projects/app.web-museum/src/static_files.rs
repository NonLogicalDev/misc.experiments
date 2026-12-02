use axum::{
    body::Body,
    http::{header, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use include_dir::{include_dir, Dir};

static DIST: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/frontend/dist");

pub async fn serve(uri: Uri) -> Response {
    let request_path = uri.path().trim_start_matches('/');
    let asset_path = if request_path.is_empty() {
        "index.html"
    } else {
        request_path
    };

    if let Some(file) = DIST.get_file(asset_path) {
        return asset_response(asset_path, file.contents());
    }

    if asset_path.contains('.') {
        return StatusCode::NOT_FOUND.into_response();
    }

    match DIST.get_file("index.html") {
        Some(file) => asset_response("index.html", file.contents()),
        None => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

fn asset_response(path: &str, bytes: &'static [u8]) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let mut response = Response::new(Body::from(bytes));
    let headers = response.headers_mut();

    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime.as_ref())
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    headers.insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&bytes.len().to_string()).expect("valid content length"),
    );

    if path.ends_with("/sw.js") {
        headers.insert(
            header::HeaderName::from_static("service-worker-allowed"),
            HeaderValue::from_static("/replay-web-page/"),
        );
    }

    response
}
