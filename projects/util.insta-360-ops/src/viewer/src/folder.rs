//! Camera originals, proxies and stitched media have separate browsing lists.
use std::{
    fs,
    path::{Path, PathBuf},
};

pub fn camera(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("insp") || ext.eq_ignore_ascii_case("insv"))
}

pub fn proxy(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("lrv"))
}

pub fn siblings(path: &Path) -> Vec<PathBuf> {
    let mut files = vec![path.to_owned()];
    let Ok(entries) = fs::read_dir(path.parent().unwrap_or(Path::new("."))) else {
        return files;
    };
    // Camera folders also contain flat JPEG/MP4 shots and proxies, which aren't panoramas.
    let originals = camera(path);
    for entry in entries.flatten() {
        let candidate = entry.path();
        if candidate == path || entry.file_name().as_encoded_bytes().starts_with(b".") {
            continue;
        }
        let include = if proxy(path) {
            proxy(&candidate)
        } else if originals {
            camera(&candidate)
        } else {
            candidate.extension().is_some_and(|ext| {
                ["jpg", "jpeg", "mp4", "mov"]
                    .iter()
                    .any(|suffix| ext.eq_ignore_ascii_case(suffix))
            })
        };
        if include && entry.file_type().is_ok_and(|kind| kind.is_file()) {
            files.push(candidate);
        }
    }
    files.sort_by_cached_key(|path| {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        name.strip_prefix("VID_")
            .or_else(|| name.strip_prefix("IMG_"))
            .or_else(|| name.strip_prefix("LRV_"))
            .unwrap_or(&name)
            .to_ascii_lowercase()
    });
    files
}
