//! Format detection and metadata indexing. Original archive bytes remain untouched.
use std::{
    collections::HashSet,
    fs::File,
    io::{self, BufRead, BufReader, Read},
    path::Path,
};

use anyhow::{bail, Context};
use flate2::read::MultiGzDecoder;
use scraper::{Html, Selector};
use serde::Serialize;
use time::{format_description, format_description::well_known::Rfc3339, OffsetDateTime};

use crate::wacz;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum ArchiveFormat {
    #[serde(rename = "wacz")]
    Wacz,
    #[serde(rename = "html")]
    Html,
    #[serde(rename = "warc")]
    Warc,
    #[serde(rename = "warc.gz")]
    WarcGz,
}

impl ArchiveFormat {
    pub fn from_filename(filename: &str) -> Option<Self> {
        let filename = filename.to_ascii_lowercase();
        if filename.ends_with(".warc.gz") {
            Some(Self::WarcGz)
        } else if filename.ends_with(".warc") {
            Some(Self::Warc)
        } else if filename.ends_with(".wacz") {
            Some(Self::Wacz)
        } else if filename.ends_with(".html") || filename.ends_with(".htm") {
            Some(Self::Html)
        } else {
            None
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Wacz => "wacz",
            Self::Html => "html",
            Self::Warc => "warc",
            Self::WarcGz => "warc.gz",
        }
    }
}

/// Some recorders write gzip-compressed WARC bytes with a .warc extension.
/// Use the bytes for those two variants so replay receives the correct suffix.
pub fn detect_uploaded_format(path: &Path, hint: ArchiveFormat) -> anyhow::Result<ArchiveFormat> {
    if !matches!(hint, ArchiveFormat::Warc | ArchiveFormat::WarcGz) {
        return Ok(hint);
    }
    let mut bytes = [0u8; 2];
    let count = File::open(path)?.read(&mut bytes)?;
    Ok(if count == 2 && bytes == [0x1f, 0x8b] {
        ArchiveFormat::WarcGz
    } else {
        ArchiveFormat::Warc
    })
}

#[derive(Debug, Default)]
pub struct InspectedArchive {
    pub title: Option<String>,
    pub original_url: Option<String>,
    pub captured_at: Option<String>,
    pub page_count: u64,
    pub pages: Vec<ArchivePage>,
}

#[derive(Debug, Clone)]
pub struct ArchivePage {
    pub url: String,
    pub title: Option<String>,
    pub captured_at: Option<String>,
    pub page_type: String,
}

pub fn inspect(path: &Path, format: ArchiveFormat) -> anyhow::Result<InspectedArchive> {
    match format {
        ArchiveFormat::Wacz => wacz::inspect_wacz(path),
        ArchiveFormat::Html => inspect_html(path),
        ArchiveFormat::Warc | ArchiveFormat::WarcGz => {
            inspect_warc(path, format == ArchiveFormat::WarcGz)
        }
    }
}

/// Read only the beginning of an HTML archive for metadata. Pages can contain
/// very large embedded assets, which must never be loaded into memory here.
fn inspect_html(path: &Path) -> anyhow::Result<InspectedArchive> {
    let mut prefix = Vec::new();
    if let Some(index) = singlefile_zip_index(path)? {
        let mut zip = zip::ZipArchive::new(File::open(path)?)?;
        zip.by_name(&index)?
            .take(2 * 1024 * 1024)
            .read_to_end(&mut prefix)?;
    } else {
        File::open(path)?
            .take(2 * 1024 * 1024)
            .read_to_end(&mut prefix)?;
    }
    let text = String::from_utf8_lossy(&prefix);
    let lower = text.to_ascii_lowercase();
    if !["<!doctype html", "<html", "<head", "<body"]
        .iter()
        .any(|tag| lower.contains(tag))
    {
        bail!("file does not appear to be an HTML document");
    }

    let doc = Html::parse_document(&text);
    let selector = |value: &str| Selector::parse(value).expect("valid constant selector");
    let title = doc
        .select(&selector("title"))
        .next()
        .map(|e| e.text().collect::<String>())
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());

    // The extension writes a comment near the beginning of its output. Only
    // trust lines in that comment, rather than matching arbitrary page text.
    let mut original_url = None;
    let mut captured_at = None;
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("<!--") {
        rest = &rest[start + 4..];
        let Some(end) = rest.find("-->") else {
            break;
        };
        let comment = &rest[..end];
        rest = &rest[end + 3..];
        if !comment
            .to_ascii_lowercase()
            .contains("page saved with singlefile")
        {
            continue;
        }
        for line in comment.lines() {
            let line = line.trim();
            if let Some((key, value)) = line.split_once(':') {
                if key.trim().eq_ignore_ascii_case("url") {
                    original_url = usable_url(value.trim());
                } else if key.trim().eq_ignore_ascii_case("saved date") {
                    captured_at = parse_saved_date(value.trim());
                }
            }
        }
        break;
    }
    if original_url.is_none() {
        original_url = doc
            .select(&selector("link[rel~='canonical'][href]"))
            .filter_map(|e| e.value().attr("href"))
            .find_map(usable_url)
            .or_else(|| {
                doc.select(&selector("meta[property='og:url'][content]"))
                    .filter_map(|e| e.value().attr("content"))
                    .find_map(usable_url)
            });
    }
    let page = ArchivePage {
        url: original_url.clone().unwrap_or_default(),
        title: title.clone(),
        captured_at: captured_at.clone(),
        page_type: "page".into(),
    };
    Ok(InspectedArchive {
        title,
        original_url,
        captured_at,
        page_count: 1,
        pages: vec![page],
    })
}

/// Compressed SingleFile exports are HTML/ZIP polyglots. The extension's
/// bootstrap needs scripts; read its ZIP entries directly instead so the
/// archived content can remain script-free and offline.
pub fn singlefile_zip_index(path: &Path) -> anyhow::Result<Option<String>> {
    let mut prefix = Vec::new();
    File::open(path)?.take(4096).read_to_end(&mut prefix)?;
    let prefix = String::from_utf8_lossy(&prefix).to_ascii_lowercase();
    if !prefix.contains("<html") || !prefix.contains("data-sfz") {
        return Ok(None);
    }
    let mut zip =
        zip::ZipArchive::new(File::open(path)?).context("invalid compressed SingleFile archive")?;
    let index = match zip.by_name("manifest.json") {
        Ok(mut manifest) => {
            if manifest.size() > 1024 * 1024 {
                bail!("SingleFile manifest is too large");
            }
            let mut bytes = Vec::new();
            manifest.read_to_end(&mut bytes)?;
            serde_json::from_slice::<serde_json::Value>(&bytes)
                .ok()
                .and_then(|v| {
                    v.get("indexFilename")
                        .and_then(|s| s.as_str())
                        .map(ToOwned::to_owned)
                })
                .unwrap_or_else(|| "index.html".into())
        }
        Err(zip::result::ZipError::FileNotFound) => "index.html".into(),
        Err(err) => return Err(err.into()),
    };
    if !safe_zip_path(&index) {
        bail!("invalid SingleFile index path");
    }
    zip.by_name(&index).context("SingleFile index is missing")?;
    Ok(Some(index))
}

pub fn safe_zip_path(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

pub fn read_singlefile_zip_member(
    path: &Path,
    member: &str,
    limit: u64,
) -> anyhow::Result<Vec<u8>> {
    if !safe_zip_path(member) {
        bail!("invalid archive resource path");
    }
    let mut zip = zip::ZipArchive::new(File::open(path)?)?;
    let mut entry = zip.by_name(member)?;
    if entry.is_dir() || entry.size() > limit {
        bail!("archive resource exceeds size limit");
    }
    let mut result = Vec::new();
    entry.read_to_end(&mut result)?;
    Ok(result)
}

fn usable_url(url: &str) -> Option<String> {
    let url = url.trim();
    (url.starts_with("https://") || url.starts_with("http://")).then(|| url.to_owned())
}

fn parse_saved_date(value: &str) -> Option<String> {
    if let Ok(date) = OffsetDateTime::parse(value, &Rfc3339) {
        return date.format(&Rfc3339).ok();
    }
    // SingleFile uses JavaScript's Date.toString() format, e.g. "Sat Feb 15
    // 2020 08:13:40 GMT-0500 (Eastern Standard Time)".
    let value = value.split(" (").next()?.trim();
    let format = format_description::parse("[weekday repr:short] [month repr:short] [day] [year] [hour]:[minute]:[second] GMT[offset_hour sign:mandatory][offset_minute]").ok()?;
    OffsetDateTime::parse(value, &format)
        .ok()?
        .format(&Rfc3339)
        .ok()
}

const MAX_HEADER: usize = 64 * 1024;

fn read_line_bounded(reader: &mut impl BufRead, max: usize) -> anyhow::Result<String> {
    let mut bytes = Vec::new();
    reader
        .take((max + 1) as u64)
        .read_until(b'\n', &mut bytes)?;
    if bytes.len() > max {
        bail!("archive record header exceeds limit");
    }
    String::from_utf8(bytes).context("archive record header is not UTF-8")
}

/// WARC gzip commonly consists of one gzip member per record. A multi-member
/// decoder is necessary; a single-member decoder silently loses later pages.
fn inspect_warc(path: &Path, compressed: bool) -> anyhow::Result<InspectedArchive> {
    let file = File::open(path)?;
    let input: Box<dyn Read> = if compressed {
        Box::new(MultiGzDecoder::new(file))
    } else {
        Box::new(file)
    };
    let mut reader = BufReader::new(input);
    let mut records = 0usize;
    let mut html_urls = HashSet::new();
    let mut candidates = Vec::new();
    loop {
        let mut line = read_line_bounded(&mut reader, MAX_HEADER)?;
        while line.trim().is_empty() && !line.is_empty() {
            line = read_line_bounded(&mut reader, MAX_HEADER)?;
        }
        if line.is_empty() {
            break;
        }
        if !line.trim_end().starts_with("WARC/1.") {
            bail!("invalid WARC record signature");
        }
        records += 1;
        let mut headers = Vec::new();
        let mut header_bytes = line.len();
        loop {
            line = read_line_bounded(&mut reader, MAX_HEADER)?;
            if line.is_empty() {
                bail!("truncated WARC header");
            }
            header_bytes += line.len();
            if header_bytes > MAX_HEADER {
                bail!("WARC record header exceeds limit");
            }
            if line.trim().is_empty() {
                break;
            }
            if let Some((name, value)) = line.split_once(':') {
                headers.push((name.trim().to_ascii_lowercase(), value.trim().to_owned()));
            }
        }
        let header = |name: &str| {
            headers
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.as_str())
        };
        let length = header("content-length")
            .context("missing WARC Content-Length")?
            .parse::<u64>()
            .context("invalid WARC Content-Length")?;
        let kind = header("warc-type").unwrap_or_default();
        let url = header("warc-target-uri").and_then(usable_url);
        let date = header("warc-date")
            .and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok())
            .and_then(|d| d.format(&Rfc3339).ok());
        let reference = header("warc-refers-to-target-uri").and_then(usable_url);
        let record_type = header("content-type")
            .unwrap_or_default()
            .to_ascii_lowercase();

        let mut body = reader.by_ref().take(length);
        let mut prefix = Vec::new();
        if url.is_some()
            && (kind.eq_ignore_ascii_case("response") || kind.eq_ignore_ascii_case("revisit"))
        {
            body.by_ref()
                .take(MAX_HEADER as u64)
                .read_to_end(&mut prefix)?;
        }
        let remaining = io::copy(&mut body, &mut io::sink())?;
        if remaining + prefix.len() as u64 != length {
            bail!("truncated WARC record payload");
        }

        if let Some(url) = url {
            let is_html = (kind.eq_ignore_ascii_case("resource") && is_html_mime(&record_type))
                || ((kind.eq_ignore_ascii_case("response")
                    || kind.eq_ignore_ascii_case("revisit"))
                    && http_html_response(&prefix));
            if is_html {
                html_urls.insert(url.clone());
            }
            if is_html || kind.eq_ignore_ascii_case("revisit") {
                let title = if is_html {
                    html_title_from_http(&prefix)
                } else {
                    None
                };
                candidates.push((url, date, is_html, reference, title));
            }
        }
    }
    if records == 0 {
        bail!("WARC file contains no records");
    }
    let mut seen = HashSet::new();
    let mut pages = Vec::new();
    for (url, date, is_html, reference, title) in candidates {
        if !(is_html
            || html_urls.contains(&url)
            || reference.as_ref().is_some_and(|r| html_urls.contains(r)))
        {
            continue;
        }
        if !seen.insert((url.clone(), date.clone())) {
            continue;
        }
        pages.push(ArchivePage {
            title: title.or_else(|| wacz::title_from_url(&url)),
            url,
            captured_at: date,
            page_type: "page".into(),
        });
    }
    Ok(InspectedArchive {
        title: pages.first().and_then(|p| p.title.clone()),
        original_url: pages.first().map(|p| p.url.clone()),
        captured_at: pages.first().and_then(|p| p.captured_at.clone()),
        page_count: pages.len() as u64,
        pages,
    })
}

fn html_title_from_http(prefix: &[u8]) -> Option<String> {
    let separator = prefix
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|p| p + 4)
        .or_else(|| prefix.windows(2).position(|w| w == b"\n\n").map(|p| p + 2))?;
    let body = String::from_utf8_lossy(&prefix[separator..]);
    let doc = Html::parse_document(&body);
    let selector = Selector::parse("title").ok()?;
    let title = doc.select(&selector).next()?.text().collect::<String>();
    let title = title.trim();
    (!title.is_empty()).then(|| title.to_owned())
}

fn is_html_mime(value: &str) -> bool {
    let mime = value.split(';').next().unwrap_or_default().trim();
    mime.eq_ignore_ascii_case("text/html") || mime.eq_ignore_ascii_case("application/xhtml+xml")
}

fn http_html_response(prefix: &[u8]) -> bool {
    let text = String::from_utf8_lossy(prefix);
    let mut lines = text.lines();
    let status = lines.next().unwrap_or_default();
    let Some(code) = status
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
    else {
        return false;
    };
    if !(200..300).contains(&code) {
        return false;
    }
    for line in lines {
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-type") {
                return is_html_mime(value);
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;
    use tempfile::tempdir;

    fn record(kind: &str, target: &str, date: &str, extra: &str, payload: &[u8]) -> Vec<u8> {
        let mut data = format!("WARC/1.1\r\nWARC-Type: {kind}\r\nWARC-Target-URI: {target}\r\nWARC-Date: {date}\r\nContent-Length: {}\r\n{extra}\r\n", payload.len()).into_bytes();
        data.extend_from_slice(payload);
        data.extend_from_slice(b"\r\n\r\n");
        data
    }

    fn gzip(bytes: &[u8]) -> Vec<u8> {
        let mut out = GzEncoder::new(Vec::new(), Compression::default());
        out.write_all(bytes).unwrap();
        out.finish().unwrap()
    }

    #[test]
    fn singlefile_comment_takes_precedence_over_canonical_and_entities_are_decoded() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("page.html");
        std::fs::write(&path, r#"<!DOCTYPE html><html><!-- generator note -->
<!-- Page saved with SingleFile
     url: https://example.test/original
     saved date: Sat Feb 15 2020 08:13:40 GMT-0500 (Eastern Standard Time)
--><head><title>Tea &amp; Pages</title><link rel="canonical" href="https://example.test/other"></head>
<body>Page</body></html>"#).unwrap();
        let result = inspect(&path, ArchiveFormat::Html).unwrap();
        assert_eq!(result.title.as_deref(), Some("Tea & Pages"));
        assert_eq!(
            result.original_url.as_deref(),
            Some("https://example.test/original")
        );
        assert_eq!(
            result.captured_at.as_deref(),
            Some("2020-02-15T08:13:40-05:00")
        );
        assert_eq!(result.pages.len(), 1);
    }

    #[test]
    fn generic_html_without_url_is_still_a_single_page() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("page.htm");
        std::fs::write(
            &path,
            "<!doctype html><title>No source</title><body>Saved</body>",
        )
        .unwrap();
        let result = inspect(&path, ArchiveFormat::Html).unwrap();
        assert_eq!(result.page_count, 1);
        assert_eq!(result.pages[0].url, "");
        assert_eq!(result.original_url, None);
    }

    #[test]
    fn compressed_singlefile_html_indexes_the_zip_entry_without_running_scripts() {
        use zip::{write::SimpleFileOptions, ZipWriter};
        let dir = tempdir().unwrap();
        let path = dir.path().join("compressed.html");
        let mut file = File::create(&path).unwrap();
        file.write_all(b"<!DOCTYPE html><html data-sfz><body>bootstrap</body></html>")
            .unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file("manifest.json", opts).unwrap();
        zip.write_all(br#"{"indexFilename":"pages/index.html"}"#)
            .unwrap();
        zip.start_file("pages/index.html", opts).unwrap();
        zip.write_all(b"<!doctype html><title>Compressed &amp; saved</title><body>contents</body>")
            .unwrap();
        zip.start_file("pages/style.css", opts).unwrap();
        zip.write_all(b"body { color: red }").unwrap();
        zip.finish().unwrap();
        assert_eq!(
            singlefile_zip_index(&path).unwrap().as_deref(),
            Some("pages/index.html")
        );
        assert_eq!(
            inspect(&path, ArchiveFormat::Html)
                .unwrap()
                .title
                .as_deref(),
            Some("Compressed & saved")
        );
        assert_eq!(
            read_singlefile_zip_member(&path, "pages/style.css", 1024).unwrap(),
            b"body { color: red }"
        );
        assert!(read_singlefile_zip_member(&path, "../style.css", 1024).is_err());
        assert!(read_singlefile_zip_member(&path, "pages/style.css", 3).is_err());
    }

    #[test]
    fn warc_and_concatenated_gzip_members_index_html_and_revisits() {
        let dir = tempdir().unwrap();
        let html = b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<!doctype html><title>First</title>";
        let image = b"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n\r\nnothtml";
        let first = record(
            "response",
            "https://example.test/",
            "2026-01-01T00:00:00Z",
            "Content-Type: application/http; msgtype=response\r\n",
            html,
        );
        let second = record(
            "response",
            "https://example.test/logo.png",
            "2026-01-01T00:00:01Z",
            "Content-Type: application/http; msgtype=response\r\n",
            image,
        );
        let revisit = record(
            "revisit",
            "https://example.test/",
            "2026-01-02T00:00:00Z",
            "WARC-Refers-To-Target-URI: https://example.test/\r\n",
            b"",
        );
        let plain = dir.path().join("sample.warc");
        std::fs::write(&plain, [&first[..], &second[..], &revisit[..]].concat()).unwrap();
        let compressed = dir.path().join("sample.warc.gz");
        std::fs::write(
            &compressed,
            [gzip(&first), gzip(&second), gzip(&revisit)].concat(),
        )
        .unwrap();
        for (path, format) in [
            (&plain, ArchiveFormat::Warc),
            (&compressed, ArchiveFormat::WarcGz),
        ] {
            let result = inspect(path, format).unwrap();
            assert_eq!(
                result.original_url.as_deref(),
                Some("https://example.test/")
            );
            assert_eq!(result.title.as_deref(), Some("First"));
            assert_eq!(result.page_count, 2);
            assert_eq!(
                result.pages[1].captured_at.as_deref(),
                Some("2026-01-02T00:00:00Z")
            );
        }
    }

    #[test]
    fn malformed_and_truncated_files_are_rejected() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("bad.warc");
        std::fs::write(&path, b"WARC/1.1\r\nContent-Length: 100\r\n\r\nshort").unwrap();
        assert!(inspect(&path, ArchiveFormat::Warc).is_err());
        std::fs::write(&path, b"not a warc").unwrap();
        assert!(inspect(&path, ArchiveFormat::Warc).is_err());
    }
}
