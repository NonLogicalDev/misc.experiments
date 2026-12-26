//! X3 split recordings use a primary (00) and companion (10) file with one shared shot number.
use crate::trailer::{Trailer, Value, fields};
use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};

/// Return candidate names in lens order, without opening either file. A 00
/// name alone is not evidence of a pair. Newer cameras also use that name.
pub fn paths(path: &Path) -> Option<[PathBuf; 2]> {
    let ext = path.extension()?.to_str()?;
    if !ext.eq_ignore_ascii_case("insv") {
        return None;
    }
    let (stem, shot) = path.file_stem()?.to_str()?.rsplit_once('_')?;
    let (prefix, lens) = stem.rsplit_once('_')?;
    if prefix.is_empty()
        || !matches!(lens, "00" | "10")
        || shot.is_empty()
        || !shot.bytes().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    Some(["00", "10"].map(|id| path.with_file_name(format!("{prefix}_{id}_{shot}.{ext}"))))
}

pub(crate) fn is_x3(metadata: &[u8]) -> Result<bool> {
    Ok(fields(metadata)?.contains(&(2, Value::Bytes(b"Insta360 X3"))))
}

/// Resolve a selected companion file to the metadata-bearing primary. Preserve
/// independent recordings even when their names happen to contain "_10_".
pub fn primary(path: &Path) -> PathBuf {
    if let Some([front, rear]) = paths(path)
        && path == rear
        && validate(&front, &rear).is_ok()
    {
        return front;
    }
    path.to_owned()
}

pub fn validate_metadata(primary: &[u8], secondary: &[u8]) -> Result<()> {
    let first = fields(primary)?;
    let second = fields(secondary)?;
    ensure!(is_x3(primary)?, "expected X3 primary metadata");
    for (field, name) in [
        (1, "camera serial"),
        (2, "camera model"),
        (7, "creation time"),
        (24, "first-frame timestamp"),
    ] {
        let a = first.iter().find(|f| f.0 == field);
        let b = second.iter().find(|f| f.0 == field);
        if let (Some(a), Some(b)) = (a, b) {
            ensure!(a == b, "X3 lens files have different {name}");
        }
    }
    Ok(())
}

/// Check the recording identity without requiring FFmpeg. The rear file can be
/// a plain MP4 containing only the lens track. Validate any trailer it does have.
pub fn validate(primary: &Path, secondary: &Path) -> Result<()> {
    let [front, rear] = paths(primary).context("expected X3 _00_ and _10_ INSV filenames")?;
    ensure!(
        front == primary && rear == secondary,
        "mismatched X3 lens filenames"
    );
    for path in [primary, secondary] {
        ensure!(path.is_file(), "missing X3 lens file {}", path.display());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let a = primary.metadata()?;
        let b = secondary.metadata()?;
        ensure!(
            (a.dev(), a.ino()) != (b.dev(), b.ino()),
            "X3 lens names point to the same file"
        );
    }
    let meta = Trailer::read(primary)?.payload(primary, 1)?;
    ensure!(
        is_x3(&meta)?,
        "expected X3 metadata in {}",
        primary.display()
    );
    match Trailer::read(secondary) {
        Ok(t) if t.records.iter().any(|r| r.id == 1) => {
            validate_metadata(&meta, &t.payload(secondary, 1)?)?
        }
        Ok(_) => {}
        Err(e) if e.to_string() == "missing Insta360 trailer" => {}
        Err(e) => return Err(e.context(format!("invalid X3 companion {}", secondary.display()))),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lens_marker_is_the_penultimate_filename_component() {
        let a = PathBuf::from("dir_10_777/VID_20230817_202015_00_012.INSV");
        let b = PathBuf::from("dir_10_777/VID_20230817_202015_10_012.INSV");
        assert_eq!(paths(&a), paths(&b));
        assert_eq!(paths(&b), Some([a, b]));
        for other in [
            "VID_00_001.lrv",
            "VID_11_001.insv",
            "VID_00_copy.insv",
            "VID_10.insv",
        ] {
            assert!(paths(Path::new(other)).is_none());
        }
    }

    #[test]
    fn check_common_metadata_but_allow_omitted_fields() {
        let front = b"\x12\x0bInsta360 X3\x0a\x01A\x38\x04\xc0\x01\x02";
        validate_metadata(front, front).unwrap();
        validate_metadata(front, b"\x0a\x01A").unwrap();
        for bad in [
            &b"\x12\x0bInsta360 X4"[..],
            b"\x0a\x01B",
            b"\x38\x05",
            b"\xc0\x01\x03",
        ] {
            assert!(validate_metadata(front, bad).is_err());
        }
    }
}
