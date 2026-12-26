//! Cross-check the X5's protobuf catalogs against directory entries and v3 trailers.
//! Paths from the catalogs are lookup keys only. Never open an index-supplied path.
use anyhow::{Context, Result, bail, ensure};
use insta360_core::trailer::{Trailer, Value, fields};
use serde_json::{Value as Json, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{Read, Write},
    path::Path,
};

const INFO: &str = "fileinfo_list.list";
const EDIT: &str = ".editinfo_list.list";
type Message<'a> = [(u32, Value<'a>)];

fn field<'a>(msg: &Message<'a>, id: u32) -> Result<Value<'a>> {
    let mut values = msg.iter().filter_map(|(n, v)| (*n == id).then_some(*v));
    let value = values
        .next()
        .with_context(|| format!("missing field {id}"))?;
    ensure!(values.next().is_none(), "duplicate field {id}");
    Ok(value)
}
fn bytes<'a>(msg: &Message<'a>, id: u32) -> Result<&'a [u8]> {
    let Value::Bytes(b) = field(msg, id)? else {
        bail!("expected bytes in field {id}")
    };
    Ok(b)
}
fn number(msg: &Message<'_>, id: u32) -> Result<u64> {
    let Value::Varint(n) = field(msg, id)? else {
        bail!("expected integer in field {id}")
    };
    Ok(n)
}

struct Meta {
    camera: Vec<u8>,
    model: Vec<u8>,
    created: u64,
    kind: u64,
    ordinal: u64,
    group: String,
    duration: u64,
}

fn metadata(b: &[u8]) -> Result<Meta> {
    let msg = fields(b)?;
    let group = fields(bytes(&msg, 26)?)?;
    let group_path = std::str::from_utf8(bytes(&group, 3)?)?;
    ensure!(
        !group_path.chars().any(char::is_control),
        "invalid group path"
    );
    Ok(Meta {
        camera: bytes(&msg, 1)?.to_vec(),
        model: bytes(&msg, 2)?.to_vec(),
        created: number(&msg, 7)?,
        kind: number(&group, 1)?,
        ordinal: number(&group, 2)?,
        group: group_path.to_owned(),
        duration: if msg.iter().any(|(i, _)| *i == 10) {
            number(&msg, 10)?
        } else {
            0
        },
    })
}

fn read_media(path: &Path, photo: bool) -> Result<(Vec<u8>, Meta)> {
    let mut head = [0; 8];
    File::open(path)?.read_exact(&mut head)?;
    if photo {
        ensure!(head.starts_with(&[255, 216]), "bad JPEG signature")
    } else {
        ensure!(&head[4..] == b"ftyp", "missing MP4 ftyp header")
    }
    let trailer = Trailer::read(path)?;
    let mut records = trailer.records.iter().filter(|r| r.id == 1);
    let record = records.next().context("missing metadata record")?;
    ensure!(
        records.next().is_none() && record.format == 1 && record.length <= 1024 * 1024,
        "invalid metadata record"
    );
    let raw = trailer.payload(path, 1)?;
    let meta = metadata(&raw)?;
    if !photo {
        let expected = number(&fields(&raw)?, 9)?;
        ensure!(
            trailer.start == expected,
            "pre-trailer bytes {} differ from field 9 ({expected})",
            trailer.start
        );
    }
    Ok((raw, meta))
}

#[derive(Default)]
struct Report {
    errors: Vec<Json>,
    warnings: Vec<Json>,
    originals: usize,
    proxies: usize,
    paired: usize,
    matched: usize,
    hidden: Vec<String>,
    index_rows: Option<usize>,
    edit_rows: Option<usize>,
    groups: BTreeMap<String, Vec<String>>,
}

fn issue(code: &str, path: &str, detail: impl std::fmt::Display) -> Json {
    json!({"code":code,"path":path,"detail":detail.to_string()})
}

impl Report {
    fn print(&self, output: &mut impl Write, structured: bool) -> Result<()> {
        if structured {
            serde_json::to_writer_pretty(
                &mut *output,
                &json!({
                    "originals":self.originals,"proxies":self.proxies,"paired":self.paired,
                    "fileinfo_rows":self.index_rows,"matching_metadata":self.matched,
                    "editinfo_rows":self.edit_rows,"continuations":self.groups,
                    "ignored_hidden_files":self.hidden, "errors":self.errors,"warnings":self.warnings,
                }),
            )?;
            writeln!(output)?;
        } else {
            let count =
                |n: Option<usize>| n.map_or_else(|| "unavailable".to_owned(), |v| v.to_string());
            writeln!(
                output,
                "X5 DCIM · {} originals · {} proxies · {} verified pairs · {} hidden files skipped",
                self.originals,
                self.proxies,
                self.paired,
                self.hidden.len()
            )?;
            writeln!(
                output,
                "{} fileinfo rows · {} exact metadata matches · {} editinfo rows",
                count(self.index_rows),
                self.matched,
                count(self.edit_rows)
            )?;
            for (title, items) in [("ERROR", &self.errors), ("WARN", &self.warnings)] {
                for item in items {
                    writeln!(
                        output,
                        "{title} {}  {}  {}",
                        item["code"].as_str().unwrap(),
                        item["path"].as_str().unwrap(),
                        item["detail"].as_str().unwrap()
                    )?;
                }
            }
            writeln!(
                output,
                "Errors {} · Warnings {} · No files changed",
                self.errors.len(),
                self.warnings.len()
            )?;
        }
        Ok(())
    }
}

fn catalog(root: &Path, name: &str, report: &mut Report) -> Result<BTreeMap<String, Vec<u8>>> {
    let path = root.join(name);
    let stat = path.symlink_metadata()?;
    ensure!(
        stat.is_file() && stat.len() <= 64 * 1024 * 1024,
        "expected a regular catalog up to 64 MiB"
    );
    let raw = fs::read(path)?;
    let msg = fields(&raw)?;
    let mut entries = BTreeMap::new();
    if name == EDIT {
        for n in [2, 3] {
            if msg.iter().any(|(id, _)| *id == n) {
                let text = std::str::from_utf8(bytes(&msg, n)?)?;
                ensure!(!text.is_empty(), "empty edit catalog header {n}");
            }
        }
    }
    let mut count = 0;
    for &(id, row) in &msg {
        if id != 1 {
            continue;
        }
        count += 1;
        let mut label = format!("{name} row {count}");
        let result = (|| -> Result<()> {
            let Value::Bytes(data) = row else {
                bail!("expected a nested message")
            };
            let info = fields(data)?;
            let key = std::str::from_utf8(bytes(&info, 1)?)?;
            let parts: Vec<_> = key.split('/').collect();
            ensure!(
                parts.len() == 4
                    && parts[0].is_empty()
                    && parts[1] == "DCIM"
                    && parts[2].starts_with("Camera")
                    && !parts[3].is_empty()
                    && !parts[3].starts_with('.')
                    && !key.chars().any(char::is_control),
                "invalid catalog path"
            );
            label = key.to_owned();
            let payload = if name == INFO {
                bytes(&info, 2)?
            } else {
                bytes(&info, 5)?
            };
            if name == INFO {
                metadata(payload)?;
            } else {
                let summary = fields(payload)?;
                for id in 1..=5 {
                    number(&summary, id)?;
                }
            }
            ensure!(!entries.contains_key(key), "duplicate catalog path");
            entries.insert(key.to_owned(), payload.to_vec());
            Ok(())
        })();
        if let Err(error) = result {
            report.errors.push(issue(
                "invalid_row",
                &label,
                format!("{name} row {count}: {error:#}"),
            ));
        }
    }
    if name == INFO {
        report.index_rows = Some(count)
    } else {
        report.edit_rows = Some(count)
    }
    Ok(entries)
}

fn proxy(key: &str) -> Option<String> {
    let (dir, file) = key.rsplit_once('/')?;
    let (prefix, id) = file
        .strip_prefix("VID_")?
        .rsplit_once('.')?
        .0
        .rsplit_once("_00_")?;
    Some(format!("{dir}/LRV_{prefix}_01_{id}.lrv"))
}

fn check_pairs(data: &BTreeMap<String, Meta>, paths: &BTreeSet<String>, report: &mut Report) {
    let mut expected = BTreeSet::new();
    for key in paths {
        if !key.ends_with(".insv") && !key.ends_with(".mp4") {
            continue;
        }
        let Some(name) = proxy(key) else {
            report.errors.push(issue(
                "unexpected_name",
                key,
                "Expected VID_<date>_<time>_00_<id>",
            ));
            continue;
        };
        if !expected.insert(name.clone()) {
            report.errors.push(issue(
                "ambiguous_proxy",
                &name,
                "Multiple originals would share this proxy",
            ));
        }
        if !paths.contains(&name) {
            report
                .errors
                .push(issue("missing_proxy", &name, format!("Expected for {key}")));
        } else if let (Some(a), Some(b)) = (data.get(key), data.get(&name)) {
            if a.group != b.group
                || a.ordinal.checked_add(1) != Some(b.ordinal)
                || a.created != b.created
                || a.camera != b.camera
                || a.model != b.model
                || a.kind != b.kind
                || a.duration != b.duration
            {
                report.errors.push(issue(
                    "proxy_mismatch",
                    &name,
                    format!("Camera, time, duration or group differs from {key}"),
                ));
            } else {
                report.paired += 1;
            }
        }
    }
    for key in paths.difference(&expected).filter(|p| p.ends_with(".lrv")) {
        report
            .errors
            .push(issue("orphan_proxy", key, "No matching original video"));
    }
}

pub fn check(root: &Path, structured: bool, output: &mut impl Write) -> Result<()> {
    let mut report = Report::default();
    let mut load = |name| match catalog(root, name, &mut report) {
        Ok(entries) => Some(entries),
        Err(e) => {
            report
                .errors
                .push(issue("unreadable_catalog", name, format!("{e:#}")));
            None
        }
    };
    let info = load(INFO);
    let edit = load(EDIT);
    let mut data = BTreeMap::new();
    let mut paths = BTreeSet::new();
    let mut folders = 0;
    for dir in fs::read_dir(root).context("expected a readable DCIM directory")? {
        let dir = dir?;
        let folder = dir.file_name().to_string_lossy().into_owned();
        if !folder.starts_with("Camera") || !dir.file_type()?.is_dir() {
            continue;
        }
        folders += 1;
        for file in fs::read_dir(dir.path())? {
            let file = file?;
            let name = file.file_name().to_string_lossy().into_owned();
            let key = format!("/DCIM/{folder}/{name}");
            if name.starts_with('.') {
                report.hidden.push(key);
                continue;
            }
            if !file.file_type()?.is_file() {
                report
                    .warnings
                    .push(issue("ignored_entry", &key, "Skipped non-regular entry"));
                continue;
            }
            let ext = name.rsplit_once('.').map_or("", |p| p.1);
            if !matches!(ext, "mp4" | "insv" | "jpg" | "insp" | "lrv") {
                report.warnings.push(issue(
                    "unknown_file",
                    &key,
                    "Not a recognized X5 filename extension",
                ));
                continue;
            }
            let is_proxy = ext == "lrv";
            if is_proxy {
                report.proxies += 1;
            } else {
                report.originals += 1;
            }
            paths.insert(key.clone());
            let indexed = info.as_ref().and_then(|list| list.get(&key));
            if info.is_some() && !is_proxy && indexed.is_none() {
                report.errors.push(issue(
                    "unindexed_original",
                    &key,
                    "Absent from fileinfo_list.list",
                ));
            }
            let (raw, m) = match read_media(&file.path(), matches!(ext, "jpg" | "insp")) {
                Ok(ok) => ok,
                Err(e) => {
                    report
                        .errors
                        .push(issue("invalid_media", &key, format!("{e:#}")));
                    continue;
                }
            };
            if let Some(stored) = indexed {
                if *stored == raw {
                    report.matched += 1
                } else {
                    report.errors.push(issue(
                        "metadata_mismatch",
                        &key,
                        "fileinfo payload differs from trailer record 1",
                    ));
                }
            }
            let stamp = name.split('_').skip(1).take(2).collect::<String>();
            if stamp.len() != 14 || stamp != m.created.to_string() {
                report.errors.push(issue(
                    "timestamp_mismatch",
                    &key,
                    "Name disagrees with creation time in field 7",
                ));
            }
            if !is_proxy
                && (m.ordinal % 2 != 0 || (m.ordinal > 0 && (m.group.is_empty() || m.group == key)))
            {
                report.errors.push(issue(
                    "group_mismatch",
                    &key,
                    "Unexpected group ordinal or missing continuation link",
                ));
            } else if !is_proxy && !m.group.is_empty() && m.group != key {
                if m.ordinal > 0 && m.ordinal % 2 == 0 {
                    report
                        .groups
                        .entry(m.group.clone())
                        .or_default()
                        .push(key.clone());
                } else {
                    report.errors.push(issue(
                        "group_mismatch",
                        &key,
                        format!("Unexpected link to {}", m.group),
                    ));
                }
            }
            data.insert(key, m);
        }
    }
    if folders == 0 {
        report.errors.push(issue(
            "missing_camera_folder",
            "DCIM",
            "Expected a Camera directory such as Camera01",
        ));
    }
    report.hidden.sort();
    check_pairs(&data, &paths, &mut report);
    for (head, tail) in &report.groups {
        if data
            .get(head)
            .is_none_or(|m| m.ordinal != 0 || &m.group != head)
        {
            report.errors.push(issue(
                "missing_group_head",
                head,
                format!("Referenced by {}", tail.join(", ")),
            ));
        }
    }
    for (catalog, entries) in [(INFO, &info), (EDIT, &edit)] {
        if let Some(entries) = entries {
            for key in entries.keys() {
                if !paths.contains(key) || key.ends_with(".lrv") {
                    report.errors.push(issue(
                        "stale_entry",
                        key,
                        format!("{catalog} lists a missing or non-primary file"),
                    ));
                }
            }
        }
    }
    if let Some(edit) = edit {
        for key in paths.iter().filter(|s| !s.ends_with(".lrv")) {
            if let Some(summary) = edit.get(key) {
                if let Some(m) = data.get(key) {
                    let fields = fields(summary)?;
                    let dual = key.ends_with(".insv") || key.ends_with(".insp");
                    if number(&fields, 3)? != m.kind
                        || number(&fields, 4)? != if dual { 2 } else { 1 }
                        || number(&fields, 2)?.abs_diff(m.duration.saturating_mul(1000)) >= 1000
                    {
                        report.errors.push(issue(
                            "edit_mismatch",
                            key,
                            "Edit summary disagrees with kind, capture mode or duration",
                        ));
                    }
                }
            } else if let Some(group) = report.groups.get(key) {
                report.warnings.push(issue(
                    "split_edit_gap",
                    key,
                    format!(
                        "Missing edit row for the first segment. Continued by {}",
                        group.join(", ")
                    ),
                ));
            } else {
                report.errors.push(issue(
                    "missing_edit",
                    key,
                    "Absent from .editinfo_list.list",
                ));
            }
        }
    }
    report.print(output, structured)?;
    ensure!(
        report.errors.is_empty(),
        "DCIM inconsistencies found. See the report above."
    );
    Ok(())
}
