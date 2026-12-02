use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{BufRead, BufReader, Read, Seek},
    path::Path,
};

use anyhow::{bail, Context};
use serde_json::Value;
use zip::{result::ZipError, ZipArchive};

#[derive(Debug, Default)]
pub struct InspectedWacz {
    pub title: Option<String>,
    pub original_url: Option<String>,
    pub captured_at: Option<String>,
    pub page_count: u64,
    pub pages: Vec<WaczPage>,
}

#[derive(Debug, Clone)]
pub struct WaczPage {
    pub url: String,
    pub title: Option<String>,
    pub captured_at: Option<String>,
    pub page_type: String,
}

#[derive(Debug, Default)]
struct PageSummary {
    title: Option<String>,
    url: Option<String>,
    captured_at: Option<String>,
    count: u64,
    pages: Vec<WaczPage>,
}

pub fn inspect_wacz(path: &Path) -> anyhow::Result<InspectedWacz> {
    let file = File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut zip = ZipArchive::new(file).context("WACZ file is not a readable ZIP archive")?;

    if zip.is_empty() {
        bail!("WACZ file is empty");
    }

    let datapackage = read_json_member(&mut zip, "datapackage.json")?;
    let mut pages = inspect_pages(&mut zip)?;
    add_route_pages(&mut zip, &mut pages.pages)?;
    pages.count = pages.pages.len() as u64;

    let title = pages.title.or_else(|| {
        datapackage
            .as_ref()
            .and_then(|v| string_at(v, &["/title", "/name"]))
    });
    let captured_at = pages
        .captured_at
        .or_else(|| {
            datapackage
                .as_ref()
                .and_then(|v| string_at(v, &["/created", "/created_at"]))
        })
        .and_then(|value| normalize_timestamp(&value));

    for page in &mut pages.pages {
        page.captured_at = page
            .captured_at
            .as_deref()
            .and_then(normalize_timestamp)
            .or_else(|| captured_at.clone());
    }

    Ok(InspectedWacz {
        title,
        original_url: pages.url,
        captured_at,
        page_count: pages.count,
        pages: pages.pages,
    })
}

fn read_json_member<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    name: &str,
) -> anyhow::Result<Option<Value>> {
    let mut member = match zip.by_name(name) {
        Ok(member) => member,
        Err(ZipError::FileNotFound) => return Ok(None),
        Err(err) => return Err(err).with_context(|| format!("read {name}")),
    };

    let mut body = String::new();
    member
        .read_to_string(&mut body)
        .with_context(|| format!("read {name} contents"))?;

    serde_json::from_str(&body)
        .with_context(|| format!("parse {name} as JSON"))
        .map(Some)
}

fn inspect_pages<R: Read + Seek>(zip: &mut ZipArchive<R>) -> anyhow::Result<PageSummary> {
    let member = match zip.by_name("pages/pages.jsonl") {
        Ok(member) => member,
        Err(ZipError::FileNotFound) => return Ok(PageSummary::default()),
        Err(err) => return Err(err).context("read pages/pages.jsonl"),
    };

    let reader = BufReader::new(member);
    let mut summary = PageSummary::default();

    for line in reader.lines() {
        let line = line.context("read pages/pages.jsonl line")?;
        if line.trim().is_empty() {
            continue;
        }

        let value = match serde_json::from_str::<Value>(&line) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let Some(url) = string_at(&value, &["/url", "/page/url"]) else {
            continue;
        };
        let title = string_at(&value, &["/title", "/page/title"]);
        let captured_at = string_at(
            &value,
            &[
                "/ts",
                "/timestamp",
                "/date",
                "/time",
                "/page/ts",
                "/page/timestamp",
                "/page/date",
            ],
        )
        .and_then(|value| normalize_timestamp(&value));

        if summary.url.is_none() {
            summary.url = Some(url.clone());
        }
        if summary.title.is_none() {
            summary.title = title.clone();
        }
        if summary.captured_at.is_none() {
            summary.captured_at = captured_at.clone();
        }

        summary.pages.push(WaczPage {
            url,
            title,
            captured_at,
            page_type: "page".to_owned(),
        });
    }

    summary.count = summary.pages.len() as u64;
    Ok(summary)
}

fn add_route_pages<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    pages: &mut Vec<WaczPage>,
) -> anyhow::Result<()> {
    let mut member = match zip.by_name("indexes/index.cdx") {
        Ok(member) => member,
        Err(ZipError::FileNotFound) => return Ok(()),
        Err(err) => return Err(err).context("read indexes/index.cdx"),
    };

    let mut body = String::new();
    member
        .read_to_string(&mut body)
        .context("read indexes/index.cdx contents")?;

    let known_titles = pages
        .iter()
        .filter_map(|page| {
            page.title
                .as_ref()
                .map(|title| (page.url.clone(), title.clone()))
        })
        .collect::<HashMap<_, _>>();
    let mut seen = pages
        .iter()
        .map(|page| page.url.clone())
        .collect::<HashSet<_>>();

    for line in body.lines() {
        let Some(json_start) = line.find('{') else {
            continue;
        };
        let value = match serde_json::from_str::<Value>(&line[json_start..]) {
            Ok(value) => value,
            Err(_) => continue,
        };

        let Some(url) = string_at(&value, &["/url"]) else {
            continue;
        };
        if seen.contains(&url) || !is_standalone_html_route(&value) {
            continue;
        }

        seen.insert(url.clone());
        pages.push(WaczPage {
            title: known_titles
                .get(&url)
                .cloned()
                .or_else(|| title_from_url(&url)),
            url,
            captured_at: cdx_timestamp(line),
            page_type: "route".to_owned(),
        });
    }

    Ok(())
}

fn is_standalone_html_route(value: &Value) -> bool {
    let status = value
        .pointer("/status")
        .and_then(Value::as_i64)
        .unwrap_or_default();
    let mime = value
        .pointer("/mime")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();

    status == 200 && (mime.starts_with("text/html") || mime == "application/xhtml+xml")
}

fn cdx_timestamp(line: &str) -> Option<String> {
    let mut parts = line.split_whitespace();
    let _surt = parts.next()?;
    let timestamp = parts.next()?;
    normalize_timestamp(timestamp)
}

fn normalize_timestamp(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }

    let bytes = trimmed.as_bytes();
    if bytes.len() >= 14 && bytes[..14].iter().all(u8::is_ascii_digit) {
        let year = &trimmed[0..4];
        let month = &trimmed[4..6];
        let day = &trimmed[6..8];
        let hour = &trimmed[8..10];
        let minute = &trimmed[10..12];
        let second = &trimmed[12..14];
        return Some(format!("{year}-{month}-{day}T{hour}:{minute}:{second}Z"));
    }

    Some(trimmed.to_owned())
}

fn title_from_url(url: &str) -> Option<String> {
    let without_scheme = url.split_once("://").map(|(_, rest)| rest).unwrap_or(url);
    let path = without_scheme
        .split_once('/')
        .map(|(_, path)| path)
        .unwrap_or(without_scheme);
    let path = path
        .split(['?', '#'])
        .next()
        .unwrap_or(path)
        .trim_matches('/');
    let source = if path.is_empty() {
        without_scheme.split('/').next().unwrap_or(without_scheme)
    } else {
        path.rsplit('/').next().unwrap_or(path)
    };
    let title = source.replace(['-', '_'], " ");
    let title = title.trim();
    (!title.is_empty()).then(|| title.to_owned())
}

fn string_at(value: &Value, pointers: &[&str]) -> Option<String> {
    for pointer in pointers {
        if let Some(found) = value.pointer(pointer).and_then(Value::as_str) {
            let trimmed = found.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_owned());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use tempfile::tempdir;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    use super::inspect_wacz;

    #[test]
    fn inspect_wacz_reads_datapackage_and_first_page() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("sample.wacz");
        let file = std::fs::File::create(&path).unwrap();
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

        zip.start_file("datapackage.json", options).unwrap();
        zip.write_all(br#"{"title":"Fallback title","created":"2026-05-30T00:00:00Z"}"#)
            .unwrap();
        zip.start_file("pages/pages.jsonl", options).unwrap();
        zip.write_all(br#"{"format":"json-pages-1.0","id":"pages","title":"All Pages"}"#)
            .unwrap();
        zip.write_all(b"\n").unwrap();
        zip.write_all(
            br#"{"url":"https://example.com/","title":"Example Snapshot","timestamp":"2026-05-29T12:00:00Z"}"#,
        )
        .unwrap();
        zip.write_all(b"\n").unwrap();
        zip.write_all(br#"{"url":"https://example.com/next","title":"Next"}"#)
            .unwrap();
        zip.start_file("indexes/index.cdx", options).unwrap();
        zip.write_all(
            br#"com,example)/route 20260529121500000 {"url":"https://example.com/route","mime":"text/html","status":200}"#,
        )
        .unwrap();
        zip.finish().unwrap();

        let inspected = inspect_wacz(&path).unwrap();
        assert_eq!(inspected.title.as_deref(), Some("Example Snapshot"));
        assert_eq!(
            inspected.original_url.as_deref(),
            Some("https://example.com/")
        );
        assert_eq!(
            inspected.captured_at.as_deref(),
            Some("2026-05-29T12:00:00Z")
        );
        assert_eq!(inspected.page_count, 3);
        assert_eq!(
            inspected.pages[0].title.as_deref(),
            Some("Example Snapshot")
        );
        assert_eq!(
            inspected.pages[1].captured_at.as_deref(),
            Some("2026-05-29T12:00:00Z")
        );
        assert_eq!(inspected.pages[2].url, "https://example.com/route");
        assert_eq!(
            inspected.pages[2].captured_at.as_deref(),
            Some("2026-05-29T12:15:00Z")
        );
        assert_eq!(inspected.pages[2].page_type, "route");
    }
}
