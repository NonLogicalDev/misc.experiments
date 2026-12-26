//! The camera stores opaque bytes inside moov/udta/free. Use only its verified
//! zero tail. The moov size, sample offsets and trailing inst box stay fixed.
use super::Location;
use anyhow::{Context, Result, ensure};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
};

const XYZ: &[u8; 4] = b"\xa9xyz";

#[derive(Clone, Copy)]
struct Atom {
    tag: [u8; 4],
    start: u64,
    header: u64,
    end: u64,
}

fn children(file: &mut (impl Read + Seek), parent: Atom) -> Result<Vec<Atom>> {
    let mut start = parent.start + parent.header;
    let mut atoms = Vec::new();
    while start < parent.end {
        let remaining = parent.end - start;
        ensure!(remaining >= 8 && atoms.len() < 4096, "invalid MP4 box list");
        file.seek(SeekFrom::Start(start))?;
        let mut buf = [0; 8];
        file.read_exact(&mut buf)?;
        let tag = buf[4..].try_into()?;
        let size = u32::from_be_bytes(buf[..4].try_into()?);
        // A large recording can have a 64-bit mdat size. Skip it without loading the movie.
        let (header, size) = if size == 1 {
            ensure!(remaining >= 16, "truncated extended MP4 size");
            file.read_exact(&mut buf)?;
            (16, u64::from_be_bytes(buf))
        } else {
            (8, u64::from(size))
        };
        ensure!((header..=remaining).contains(&size), "invalid MP4 box size");
        atoms.push(Atom {
            tag,
            start,
            header,
            end: start + size,
        });
        start += size;
    }
    Ok(atoms)
}

fn one(atoms: &[Atom], tag: &[u8; 4]) -> Result<Atom> {
    let mut found = atoms.iter().filter(|a| &a.tag == tag);
    let first = found
        .next()
        .with_context(|| format!("missing {}", String::from_utf8_lossy(tag)))?;
    ensure!(found.next().is_none(), "duplicate MP4 box");
    Ok(*first)
}

struct Slot {
    free: Atom,
    end: u64,
    location: Option<Location>,
}

fn locate(file: &mut (impl Read + Seek)) -> Result<Slot> {
    let end = file.seek(SeekFrom::End(0))?;
    let top = children(
        file,
        Atom {
            tag: *b"root",
            start: 0,
            header: 0,
            end,
        },
    )?;
    one(&top, b"ftyp")?;
    one(&top, b"inst")?;
    let moov = children(file, one(&top, b"moov")?)?;
    ensure!(
        !top.iter()
            .chain(&moov)
            .any(|a| matches!(&a.tag, b"meta" | b"loci" | b"\xa9xyz")),
        "another MP4 location or metadata container is present"
    );
    let user = one(&moov, b"udta")?;
    let boxes = children(file, user)?;
    ensure!(
        matches!(boxes.len(), 3 | 4)
            && &boxes[0].tag == b"AMBA"
            && &boxes[1].tag == b"nail"
            && &boxes[2].tag == b"free"
            && boxes[2].header == 8
            && boxes.get(3).is_none_or(|a| &a.tag == XYZ && a.header == 8),
        "unsupported X5 user data or conflicting location tags"
    );
    let location = if let Some(tag) = boxes.get(3) {
        let size = tag.end - tag.start;
        ensure!(
            (13..=2048).contains(&size),
            "invalid QuickTime location size"
        );
        file.seek(SeekFrom::Start(tag.start + 8))?;
        let mut data = vec![0; size as usize - 8];
        file.read_exact(&mut data)?;
        let len = u16::from_be_bytes(data[..2].try_into()?) as usize;
        ensure!(
            len == data.len() - 4,
            "invalid QuickTime location text length"
        );
        Some(parse(std::str::from_utf8(&data[4..])?)?)
    } else {
        None
    };
    Ok(Slot {
        free: boxes[2],
        end: user.end,
        location,
    })
}

// ISO 6709 signed decimal degrees, with optional signed altitude in metres.
fn parse(text: &str) -> Result<Location> {
    fn component(s: &mut &str, digits: Option<usize>) -> Result<f64> {
        ensure!(
            s.starts_with(['+', '-']),
            "expected signed location component"
        );
        let end = s[1..].find(['+', '-']).map_or(s.len(), |n| n + 1);
        let (value, rest) = s.split_at(end);
        let integer = value[1..].split('.').next().unwrap();
        ensure!(
            !integer.is_empty()
                && digits.is_none_or(|n| integer.len() == n)
                && value[1..].bytes().all(|b| b.is_ascii_digit() || b == b'.'),
            "expected decimal degrees"
        );
        *s = rest;
        Ok(value.parse()?)
    }
    let mut s = text
        .strip_suffix('/')
        .context("missing ISO 6709 terminator")?;
    let latitude = component(&mut s, Some(2))?;
    let longitude = component(&mut s, Some(3))?;
    let altitude = if s.is_empty() {
        None
    } else {
        Some(component(&mut s, None)?)
    };
    ensure!(s.is_empty(), "unexpected location suffix");
    let fix = Location {
        latitude,
        longitude,
        altitude,
    };
    fix.validate()?;
    Ok(fix)
}

pub(super) fn read(file: &mut File) -> Result<Option<Location>> {
    Ok(locate(file)?.location)
}

pub(super) fn write(file: &mut File, location: Location) -> Result<()> {
    set(file, location)
}

fn set(file: &mut (impl Read + Seek + Write), location: Location) -> Result<()> {
    location.validate()?;
    let Slot {
        free,
        end,
        location: old,
    } = locate(file)?;
    let mut text = format!("{:+011.7}{:+012.7}", location.latitude, location.longitude);
    if let Some(alt) = location.altitude.or_else(|| old.and_then(|p| p.altitude)) {
        text.push_str(&format!("{alt:+}"));
    }
    text.push('/');
    let size = u32::try_from(12 + text.len())?;
    let start = end
        .checked_sub(u64::from(size))
        .context("no room for location")?;
    let remaining = start
        .checked_sub(free.start)
        .context("no room for location")?;
    ensure!(remaining >= 8 + 2048, "insufficient reserved X5 padding");
    let new_length = u32::try_from(remaining)?;
    // Never consume nonzero data, even if the surrounding box is named free.
    let check = (free.end - free.start - 8).min(2048);
    file.seek(SeekFrom::Start(free.end - check))?;
    let mut padding = [0; 2048];
    file.read_exact(&mut padding[..check as usize])?;
    ensure!(padding.iter().all(|&b| b == 0), "X5 free tail is not empty");

    let mut patch = vec![0; start.saturating_sub(free.end) as usize];
    patch.extend(size.to_be_bytes());
    patch.extend(XYZ);
    patch.extend((text.len() as u16).to_be_bytes());
    patch.extend(0x55c4_u16.to_be_bytes()); // QuickTime 'und' language code
    patch.extend(text.as_bytes());
    file.seek(SeekFrom::Start(start.min(free.end)))?;
    file.write_all(&patch)?;
    file.seek(SeekFrom::Start(free.start))?;
    file.write_all(&new_length.to_be_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn atom(tag: &[u8; 4], bytes: &[u8]) -> Vec<u8> {
        [&((bytes.len() + 8) as u32).to_be_bytes()[..], tag, bytes].concat()
    }
    fn movie(extra: Vec<u8>) -> Cursor<Vec<u8>> {
        let vendor = [vec![0x55; 2048], vec![0; 4096]].concat();
        let user = [
            atom(b"AMBA", b"header"),
            atom(b"nail", b"image"),
            atom(b"free", &vendor),
            extra,
        ]
        .concat();
        let extended = [
            1u32.to_be_bytes().as_slice(),
            b"mdat",
            &20u64.to_be_bytes(),
            b"test",
        ]
        .concat();
        Cursor::new(
            [
                atom(b"ftyp", b"avc1"),
                extended,
                atom(b"moov", &atom(b"udta", &user)),
                atom(b"inst", b"trailer"),
            ]
            .concat(),
        )
    }
    fn fix() -> Location {
        Location {
            latitude: -1.125,
            longitude: 0.03125,
            altitude: None,
        }
    }

    #[test]
    fn stable_offsets_and_replacement() {
        let mut file = movie(vec![]);
        let old = file.get_ref().clone();
        let slot = locate(&mut file).unwrap();
        assert_eq!(slot.location, None);
        let mut point = fix();
        for (input, output) in [
            (None, None),
            (Some(1234.12567), Some(1234.12567)),
            (Some(-0.25), Some(-0.25)),
            (None, Some(-0.25)),
        ] {
            point.altitude = input;
            point.longitude += 1.;
            set(&mut file, point).unwrap();
            let current = locate(&mut file).unwrap();
            let expected = Location {
                altitude: output,
                ..point
            };
            assert_eq!(current.location, Some(expected));
            let now = file.get_ref();
            let start = slot.free.start as usize;
            assert_eq!(old.len(), now.len());
            assert_eq!(old[..start], now[..start]);
            assert_eq!(old[start + 4..start + 2056], now[start + 4..start + 2056]);
            assert_eq!(old[slot.end as usize..], now[slot.end as usize..]);
            assert_eq!(now.windows(4).filter(|b| *b == XYZ).count(), 1);
        }
    }

    #[test]
    fn refuse_occupied_padding_conflicts_and_malformed_input() {
        let mut occupied = movie(vec![]);
        let end = locate(&mut occupied).unwrap().free.end;
        occupied.get_mut()[end as usize - 1] = 9;
        let mut invalid = movie(vec![]);
        invalid.get_mut()[..4].fill(255);
        for mut file in [
            occupied,
            invalid,
            movie(atom(b"loci", b"other")),
            movie(atom(XYZ, b"bad")),
            movie([atom(XYZ, b""), atom(XYZ, b"")].concat()),
        ] {
            let before = file.get_ref().clone();
            assert!(set(&mut file, fix()).is_err());
            assert_eq!(*file.get_ref(), before);
        }
    }

    #[test]
    fn decimal_degrees_only() {
        assert_eq!(parse("-01.125+000.03125/").unwrap(), fix());
        for s in [
            "+91.0-123/",
            "+12+123+4+5/",
            "+1200+12300/",
            "-01.0+000.2",
            "NaN",
            "+12-181/",
        ] {
            assert!(parse(s).is_err());
        }
    }
}
