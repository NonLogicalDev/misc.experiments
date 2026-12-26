//! X5 JPEG/INSP. The first APP1 contains a little-endian TIFF with reserved GPS fields.
//! Keep its byte length, image offsets, MakerNote, thumbnail and any camera trailer intact.
use super::Location;
use anyhow::{Context, Result, bail, ensure};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
};

const TIFF_START: u64 = 12;
type Tags = BTreeMap<u16, (u16, u32, usize)>;

fn le32(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
}

fn pointer(b: &[u8], tags: &Tags, tag: u16) -> Result<usize> {
    let Some(&(4, 1, at)) = tags.get(&tag) else {
        bail!("missing or malformed X5 TIFF pointer {tag:#x}")
    };
    Ok(le32(b, at) as usize)
}

// Mark every directory and out-of-line value, including data we won't edit.
// A GPS rational pointing into a MakerNote or another IFD must never be writable.
fn reserve(used: &mut [bool], at: usize, size: usize) -> Result<()> {
    let range = used
        .get_mut(at..at.checked_add(size).context("TIFF overflow")?)
        .context("TIFF offset outside APP1")?;
    ensure!(!range.contains(&true), "overlapping TIFF data");
    range.fill(true);
    Ok(())
}

fn directory(b: &[u8], used: &mut [bool], at: usize) -> Result<(Tags, usize)> {
    let n = u16::from_le_bytes(
        b.get(at..at + 2)
            .context("truncated TIFF IFD")?
            .try_into()?,
    ) as usize;
    reserve(used, at, 6 + n * 12)?;
    let mut tags = Tags::new();
    for entry in (at + 2..at + 2 + n * 12).step_by(12) {
        let tag = u16::from_le_bytes(b[entry..entry + 2].try_into()?);
        let kind = u16::from_le_bytes(b[entry + 2..entry + 4].try_into()?);
        let width = match kind {
            1 | 2 | 7 => 1,
            3 => 2,
            4 | 9 => 4,
            5 | 10 => 8,
            _ => bail!("unexpected TIFF type {kind}"),
        };
        ensure!(
            !matches!(tag, 0x111 | 0x144 | 0x14a),
            "unsupported TIFF strips, tiles or sub-IFDs"
        );
        let count = le32(b, entry + 4);
        let size = (count as usize)
            .checked_mul(width)
            .context("TIFF size overflow")?;
        let mut offset = entry + 8;
        if size > 4 {
            offset = le32(b, offset) as usize;
            reserve(used, offset, size)?;
        }
        ensure!(
            tags.insert(tag, (kind, count, offset)).is_none(),
            "duplicate TIFF tag {tag:#x}"
        );
    }
    Ok((tags, le32(b, at + 2 + n * 12) as usize))
}

struct Gps {
    lat: usize,
    lon: usize,
    alt: usize,
    ns: usize,
    ew: usize,
    below: usize,
}

impl Gps {
    fn parse(b: &[u8]) -> Result<Self> {
        ensure!(
            b.starts_with(b"II*\0") && b.len() >= 8,
            "expected X5 little-endian TIFF"
        );
        let mut used = vec![false; b.len()];
        reserve(&mut used, 0, 8)?;
        let (root, thumbnail) = directory(b, &mut used, le32(b, 4) as usize)?;
        if root.contains_key(&0x8769) {
            let (exif, next) = directory(b, &mut used, pointer(b, &root, 0x8769)?)?;
            ensure!(next == 0, "unexpected Exif directory chain");
            if exif.contains_key(&0xa005) {
                let (_, next) = directory(b, &mut used, pointer(b, &exif, 0xa005)?)?;
                ensure!(next == 0, "unexpected interoperability directory chain");
            }
        }
        if thumbnail != 0 {
            let (info, next) = directory(b, &mut used, thumbnail)?;
            ensure!(next == 0, "unexpected thumbnail directory chain");
            reserve(
                &mut used,
                pointer(b, &info, 0x201)?,
                pointer(b, &info, 0x202)?,
            )?;
        }
        let (gps, next) = directory(b, &mut used, pointer(b, &root, 0x8825)?)?;
        ensure!(next == 0, "unexpected GPS directory chain");
        let field = |tag, kind, count| -> Result<usize> {
            let &(k, n, at) = gps.get(&tag).context("missing X5 GPS field")?;
            ensure!((k, n) == (kind, count), "invalid GPS field {tag}");
            Ok(at)
        };
        Ok(Self {
            ns: field(1, 2, 2)?,
            lat: field(2, 5, 3)?,
            ew: field(3, 2, 2)?,
            lon: field(4, 5, 3)?,
            below: field(5, 1, 1)?,
            alt: field(6, 5, 1)?,
        })
    }

    fn location(&self, b: &[u8]) -> Result<Option<Location>> {
        let rational = |at| -> Result<f64> {
            let d = le32(b, at + 4);
            ensure!(d != 0, "zero GPS denominator");
            Ok(f64::from(le32(b, at)) / f64::from(d))
        };
        let angle = |at, reference: usize, pair: &[u8; 2]| -> Result<f64> {
            let (d, m, s) = (rational(at)?, rational(at + 8)?, rational(at + 16)?);
            ensure!(m < 60. && s < 60., "invalid GPS minutes or seconds");
            ensure!(
                b[reference + 1] == 0 && pair.contains(&b[reference]),
                "invalid GPS hemisphere"
            );
            let value = d + (m + s / 60.) / 60.;
            Ok(if b[reference] == pair[1] {
                -value
            } else {
                value
            })
        };
        ensure!(b[self.below] <= 1, "invalid GPS altitude reference");
        let altitude = rational(self.alt)? * if b[self.below] == 1 { -1. } else { 1. };
        let fix = Location {
            latitude: angle(self.lat, self.ns, b"NS")?,
            longitude: angle(self.lon, self.ew, b"EW")?,
            altitude: (altitude != 0. || le32(b, self.alt + 4) != 1).then_some(altitude),
        };
        fix.validate()?;
        // Match the camera's exact empty representation. Newly set zeroes use
        // different denominators, including a fix at (0, 0) or explicit sea level.
        let empty = |at| {
            [0, 1, 0, 1, 0, 100]
                .iter()
                .enumerate()
                .all(|(i, n)| le32(b, at + 4 * i) == *n)
        };
        if empty(self.lat)
            && empty(self.lon)
            && fix.altitude.is_none()
            && b[self.ns] == b'N'
            && b[self.ew] == b'E'
            && b[self.below] == 0
        {
            return Ok(None);
        }
        Ok(Some(fix))
    }

    fn set(&self, b: &mut [u8], fix: Location) -> Result<()> {
        fix.validate()?;
        let put = |b: &mut [u8], at: usize, n: u32, d: u32| {
            b[at..at + 4].copy_from_slice(&n.to_le_bytes());
            b[at + 4..at + 8].copy_from_slice(&d.to_le_bytes());
        };
        for (value, at, reference, pair) in [
            (fix.latitude, self.lat, self.ns, b"NS"),
            (fix.longitude, self.lon, self.ew, b"EW"),
        ] {
            // Round before splitting to carry 59.9999999 seconds into the next minute.
            let us = (value.abs() * 3_600_000_000.).round() as u64;
            b[reference] = pair[usize::from(value < 0.)];
            put(b, at, (us / 3_600_000_000) as u32, 1);
            put(b, at + 8, (us / 60_000_000 % 60) as u32, 1);
            put(b, at + 16, (us % 60_000_000) as u32, 1_000_000);
        }
        if let Some(alt) = fix.altitude {
            let cm = (alt.abs() * 100.).round();
            ensure!(cm <= f64::from(u32::MAX), "altitude exceeds EXIF range");
            b[self.below] = u8::from(alt < 0.);
            put(b, self.alt, cm as u32, 100);
        }
        Ok(())
    }
}

fn load(file: &mut File) -> Result<(Gps, Vec<u8>)> {
    file.rewind()?;
    let mut header = [0; TIFF_START as usize];
    file.read_exact(&mut header)?;
    ensure!(
        &header[..4] == b"\xff\xd8\xff\xe1" && &header[6..] == b"Exif\0\0",
        "expected X5 JPEG with leading Exif"
    );
    let size = u16::from_be_bytes([header[4], header[5]]);
    let mut b = vec![0; size.checked_sub(8).context("invalid APP1 size")? as usize];
    file.read_exact(&mut b)?;
    Ok((Gps::parse(&b)?, b))
}

pub(super) fn read(file: &mut File) -> Result<Option<Location>> {
    let (gps, b) = load(file)?;
    gps.location(&b)
}

pub(super) fn write(file: &mut File, location: Location) -> Result<()> {
    let (gps, mut b) = load(file)?;
    gps.location(&b)?;
    gps.set(&mut b, location)?;
    file.seek(SeekFrom::Start(TIFF_START))?;
    file.write_all(&b)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty_tiff() -> Vec<u8> {
        let mut b = b"II*\0\x08\0\0\0\x01\0".to_vec();
        fn entry(b: &mut Vec<u8>, tag: u16, kind: u16, count: u32, value: u32) {
            b.extend(tag.to_le_bytes());
            b.extend(kind.to_le_bytes());
            b.extend(count.to_le_bytes());
            b.extend(value.to_le_bytes());
        }
        entry(&mut b, 0x8825, 4, 1, 26);
        b.extend([0, 0, 0, 0, 7, 0]);
        entry(&mut b, 0, 1, 4, 770);
        entry(&mut b, 1, 2, 2, b'N'.into());
        entry(&mut b, 2, 5, 3, 116);
        entry(&mut b, 3, 2, 2, b'E'.into());
        entry(&mut b, 4, 5, 3, 140);
        entry(&mut b, 5, 1, 1, 0);
        entry(&mut b, 6, 5, 1, 164);
        b.extend([0; 4]);
        for n in [0_u32, 1, 0, 1, 0, 100, 0, 1, 0, 1, 0, 100, 0, 1] {
            b.extend(n.to_le_bytes());
        }
        b
    }

    #[test]
    fn placeholders_and_zeroes() -> Result<()> {
        let mut b = empty_tiff();
        let gps = Gps::parse(&b)?;
        assert_eq!(gps.location(&b)?, None);
        for altitude in [None, Some(0.)] {
            let fix = Location {
                latitude: 0.,
                longitude: 0.,
                altitude,
            };
            gps.set(&mut b, fix)?;
            assert_eq!(gps.location(&b)?, Some(fix));
        }
        Ok(())
    }

    #[test]
    fn hemisphere_carry_and_preserved_altitude() -> Result<()> {
        let mut b = empty_tiff();
        let gps = Gps::parse(&b)?;
        let fix = Location {
            latitude: -23.125,
            longitude: -172.5,
            altitude: Some(-8.25),
        };
        gps.set(&mut b, fix)?;
        assert_eq!((b[gps.ns], b[gps.ew], b[gps.below]), (b'S', b'W', 1));
        assert_eq!(gps.location(&b)?, Some(fix));
        gps.set(
            &mut b,
            Location {
                latitude: 89.999999999999,
                longitude: 180.,
                altitude: None,
            },
        )?;
        assert_eq!(
            gps.location(&b)?,
            Some(Location {
                latitude: 90.,
                longitude: 180.,
                ..fix
            })
        );
        Ok(())
    }

    #[test]
    fn reject_bad_offsets_and_denominators() -> Result<()> {
        let mut b = empty_tiff();
        let gps = Gps::parse(&b)?;
        for i in 0..b.len() {
            assert!(Gps::parse(&b[..i]).is_err());
        }
        b[gps.lat + 4] = 0;
        assert!(gps.location(&b).is_err());
        for address in [0_u32, 12, 26, 140, 149, 164, u32::MAX] {
            b[60..64].copy_from_slice(&address.to_le_bytes());
            assert!(Gps::parse(&b).is_err());
        }
        Ok(())
    }
}
