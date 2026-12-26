//! GPano XMP and Google Spherical Video v2 metadata for our own encoder outputs.
use anyhow::{Context, Result, ensure};
use std::{
    fs::OpenOptions,
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
};

pub fn photo(out: &mut impl Write, jpeg: &[u8], width: usize) -> Result<()> {
    let h = width / 2;
    let xmp = format!(
        r#"http://ns.adobe.com/xap/1.0/{}<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:GPano="http://ns.google.com/photos/1.0/panorama/"
 GPano:ProjectionType="equirectangular" GPano:UsePanoramaViewer="True"
 GPano:FullPanoWidthPixels="{width}" GPano:FullPanoHeightPixels="{h}"
 GPano:CroppedAreaImageWidthPixels="{width}" GPano:CroppedAreaImageHeightPixels="{h}"
 GPano:CroppedAreaLeftPixels="0" GPano:CroppedAreaTopPixels="0"/>
</rdf:RDF></x:xmpmeta>"#,
        '\0'
    );
    ensure!(jpeg.starts_with(&[255, 216]), "expected JPEG");
    out.write_all(&[255, 216, 255, 225])?;
    out.write_all(&u16::try_from(xmp.len() + 2)?.to_be_bytes())?;
    out.write_all(xmp.as_bytes())?;
    out.write_all(&jpeg[2..])?;
    Ok(())
}

fn atom(tag: &[u8; 4], data: &[u8]) -> Vec<u8> {
    [&((data.len() + 8) as u32).to_be_bytes()[..], tag, data].concat()
}
fn spherical_boxes() -> Vec<u8> {
    let header = atom(b"svhd", b"\0\0\0\0insta360-ops\0");
    let projection = atom(
        b"proj",
        &[atom(b"prhd", &[0; 16]), atom(b"equi", &[0; 20])].concat(),
    );
    [
        atom(b"st3d", &[0; 5]),
        atom(b"sv3d", &[header, projection].concat()),
    ]
    .concat()
}

fn patch(b: &mut Vec<u8>, mut pos: usize, end: usize, extra: &[u8]) -> Result<bool> {
    while pos + 8 <= end {
        let size = u32::from_be_bytes(b[pos..pos + 4].try_into()?) as usize;
        ensure!(size >= 8 && pos + size <= end, "invalid MP4 child size");
        let found = match &b[pos + 4..pos + 8] {
            b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" => {
                patch(b, pos + 8, pos + size, extra)?
            }
            b"stsd" => patch(b, pos + 16, pos + size, extra)?,
            b"avc1" | b"hvc1" | b"hev1" => {
                b.splice(pos + size..pos + size, extra.iter().copied());
                true
            }
            _ => false,
        };
        if found {
            b[pos..pos + 4].copy_from_slice(&u32::try_from(size + extra.len())?.to_be_bytes());
            return Ok(true);
        }
        pos += size;
    }
    Ok(false)
}

/// Only rewrite a trailing moov box. All offsets into earlier media stay valid.
pub fn video(path: &Path) -> Result<()> {
    let mut f = OpenOptions::new().read(true).write(true).open(path)?;
    let end = f.metadata()?.len();
    let mut pos = 0;
    while pos + 8 <= end {
        f.seek(SeekFrom::Start(pos))?;
        let mut header = [0; 8];
        f.read_exact(&mut header)?;
        let mut len = u32::from_be_bytes(header[..4].try_into()?) as u64;
        if len == 1 {
            let mut b = [0; 8];
            f.read_exact(&mut b)?;
            len = u64::from_be_bytes(b);
        }
        ensure!(len >= 8 && len <= end - pos, "invalid MP4 size");
        if &header[4..] == b"moov" {
            ensure!(
                pos + len == end && len < 256 * 1024 * 1024,
                "expected a trailing moov box"
            );
            let mut moov = vec![0; len as usize];
            f.seek(SeekFrom::Start(pos))?;
            f.read_exact(&mut moov)?;
            ensure!(
                patch(&mut moov, 0, len as usize, &spherical_boxes())?,
                "missing video sample entry"
            );
            f.seek(SeekFrom::Start(pos))?;
            f.write_all(&moov)?;
            return Ok(());
        }
        pos += len;
    }
    None.context("missing moov")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nested_lengths() {
        let mut tree = atom(
            b"moov",
            &atom(b"stsd", &[vec![0; 8], atom(b"avc1", &[0; 78])].concat()),
        );
        let n = tree.len();
        assert!(patch(&mut tree, 0, n, &spherical_boxes()).unwrap());
        for i in [0, 8, 24] {
            assert_eq!(
                u32::from_be_bytes(tree[i..i + 4].try_into().unwrap()) as usize,
                tree.len() - i
            );
        }
        assert!(tree.windows(4).any(|x| x == b"equi"));
    }
}
