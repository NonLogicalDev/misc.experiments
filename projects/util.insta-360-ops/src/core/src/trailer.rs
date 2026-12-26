//! Insta360 v3 trailer. Seek to records without reading the video or reserved padding.
use anyhow::{Context, Result, bail, ensure};
use serde::Serialize;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

const MAGIC: &[u8; 32] = b"8db42d694ccc418790edff439fe026bf";
fn le(bytes: &[u8]) -> u32 {
    u32::from_le_bytes(bytes[..4].try_into().unwrap())
}
fn at<const N: usize>(f: &mut File, pos: u64) -> Result<[u8; N]> {
    let mut bytes = [0; N];
    f.seek(SeekFrom::Start(pos))?;
    f.read_exact(&mut bytes)?;
    Ok(bytes)
}
#[derive(Debug, Serialize)]
pub struct Record {
    pub id: u8,
    pub format: u8,
    pub offset: u64,
    pub length: u32,
    pub name: &'static str,
}
impl Record {
    fn parse(bytes: &[u8], offset: u64) -> Self {
        let id = bytes[1];
        let name = match id {
            0 => "index",
            1 => "extra_metadata",
            2 => "nv12_preview",
            3 => "imu",
            4 => "exposure",
            5 => "thumbnail",
            6 => "timelapse_timestamps",
            7 => "gps",
            9 => "aaa",
            10 => "anchors",
            11 => "aaa_simulation",
            22 => "dual_fisheye_previews",
            _ => "unknown",
        };
        Self {
            id,
            format: bytes[0],
            offset,
            length: le(&bytes[2..]),
            name,
        }
    }
}
#[derive(Debug, Serialize)]
pub struct Trailer {
    pub version: u32,
    pub start: u64,
    pub records: Vec<Record>,
}
impl Trailer {
    pub fn read(path: &Path) -> Result<Self> {
        let mut f = File::open(path)?;
        let n = f.metadata()?.len();
        ensure!(n >= 72, "truncated input");
        let mut end = n - 72;
        let tail = at::<72>(&mut f, end)?;
        ensure!(&tail[40..] == MAGIC, "missing Insta360 trailer");
        let version = le(&tail[36..]);
        ensure!(version == 3, "unsupported trailer version {version}");
        let size = le(&tail[32..]) as u64;
        ensure!((78..=n).contains(&size), "invalid trailer size");
        let start = n - size;
        let mut records = Vec::new();
        while end > start {
            ensure!(
                end - start >= 6 && records.len() < 256,
                "invalid record boundary"
            );
            let footer = at::<6>(&mut f, end - 6)?;
            let len = le(&footer[2..]) as u64;
            ensure!(len + 6 <= end - start, "record exceeds trailer");
            end -= len + 6;
            let record = Record::parse(&footer, end);
            let indexed = record.id == 0;
            records.push(record);
            if indexed {
                ensure!(
                    len.is_multiple_of(10) && len <= 2560,
                    "invalid index length"
                );
                for i in 0..len / 10 {
                    let entry = at::<10>(&mut f, end + i * 10)?;
                    let size = le(&entry[2..]) as u64;
                    if size == 0 {
                        continue;
                    }
                    let offset = start + le(&entry[6..]) as u64;
                    ensure!(offset + size + 6 <= end, "indexed record exceeds trailer");
                    let footer = at::<6>(&mut f, offset + size)?;
                    ensure!(
                        entry[0] == footer[1]
                            && entry[1] == footer[0]
                            && entry[2..6] == footer[2..],
                        "record {} footer mismatch",
                        entry[0]
                    );
                    records.push(Record::parse(&footer, offset));
                }
                break;
            }
        }
        records.sort_by_key(|r| r.offset);
        for pair in records.windows(2) {
            ensure!(
                pair[0].offset + pair[0].length as u64 + 6 <= pair[1].offset,
                "overlapping records"
            );
        }
        Ok(Self {
            version,
            start,
            records,
        })
    }
    pub fn payload(&self, path: &Path, id: u8) -> Result<Vec<u8>> {
        let rec = self
            .records
            .iter()
            .find(|r| r.id == id)
            .with_context(|| format!("missing record {id}"))?;
        ensure!(
            rec.length <= 256 * 1024 * 1024,
            "record {id} exceeds 256 MiB"
        );
        let mut f = File::open(path)?;
        f.seek(SeekFrom::Start(rec.offset))?;
        let mut b = vec![0; rec.length as usize];
        f.read_exact(&mut b)?;
        Ok(b)
    }
}
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Value<'a> {
    Varint(u64),
    Fixed32(u32),
    Fixed64(u64),
    Bytes(&'a [u8]),
}
fn take<'a>(b: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (v, rest) = b.split_at_checked(n).context("truncated protobuf")?;
    *b = rest;
    Ok(v)
}
fn varint(b: &mut &[u8]) -> Result<u64> {
    let mut v = 0;
    for i in 0..10 {
        let byte = take(b, 1)?[0];
        ensure!(i != 9 || byte <= 1, "protobuf varint overflow");
        v |= ((byte & 127) as u64) << (7 * i);
        if byte < 128 {
            return Ok(v);
        }
    }
    bail!("invalid varint")
}
pub fn fields(mut b: &[u8]) -> Result<Vec<(u32, Value<'_>)>> {
    let mut out = Vec::new();
    while !b.is_empty() {
        ensure!(out.len() < 16384, "too many fields");
        let tag = varint(&mut b)?;
        ensure!((8..=u32::MAX as u64).contains(&tag), "invalid protobuf tag");
        let value = match tag & 7 {
            0 => Value::Varint(varint(&mut b)?),
            1 => Value::Fixed64(u64::from_le_bytes(take(&mut b, 8)?.try_into()?)),
            2 => {
                let n = usize::try_from(varint(&mut b)?)?;
                Value::Bytes(take(&mut b, n)?)
            }
            5 => Value::Fixed32(le(take(&mut b, 4)?)),
            _ => bail!("unsupported protobuf wire type"),
        };
        out.push(((tag >> 3) as u32, value));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wire_types() {
        assert_eq!(
            fields(&[8, 150, 1, 18, 2, 1, 3]).unwrap(),
            vec![(1, Value::Varint(150)), (2, Value::Bytes(&[1, 3]))]
        );
        for b in [&[8, 128][..], &[10, 10, 1], &[0], &[255; 12]] {
            assert!(fields(b).is_err());
        }
    }
}
