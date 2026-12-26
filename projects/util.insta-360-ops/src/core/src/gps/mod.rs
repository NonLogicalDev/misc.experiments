//! Static shot locations in existing camera containers. Private camera records stay intact.
mod photo;
mod video;

use anyhow::{Result, bail, ensure};
use serde::Serialize;
use std::{fs::File, path::Path};

#[derive(Debug, Copy, Clone, PartialEq, Serialize)]
pub struct Location {
    pub latitude: f64,
    pub longitude: f64,
    pub altitude: Option<f64>,
}

impl Location {
    pub fn validate(self) -> Result<()> {
        ensure!(
            (-90.0..=90.0).contains(&self.latitude),
            "latitude must be between -90 and 90"
        );
        ensure!(
            (-180.0..=180.0).contains(&self.longitude),
            "longitude must be between -180 and 180"
        );
        ensure!(
            self.altitude.is_none_or(f64::is_finite),
            "altitude must be finite"
        );
        Ok(())
    }
}

#[derive(Copy, Clone)]
pub enum Format {
    Exif,
    QuickTime,
}

impl Format {
    pub fn for_path(path: &Path) -> Result<Self> {
        match path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str()
        {
            "insp" | "jpg" | "jpeg" => Ok(Self::Exif),
            "insv" | "mp4" | "lrv" => Ok(Self::QuickTime),
            _ => bail!("expected an X5 INSP, JPG, INSV, MP4 or LRV file"),
        }
    }

    pub fn read(self, file: &mut File) -> Result<Option<Location>> {
        let fix = match self {
            Self::Exif => photo::read(file)?,
            Self::QuickTime => video::read(file)?,
        };
        if let Some(location) = fix {
            location.validate()?;
        }
        Ok(fix)
    }

    /// Edit a staged file and verify the resulting tag before publishing it.
    pub fn set(self, file: &mut File, location: Location) -> Result<Location> {
        location.validate()?;
        let size = file.metadata()?.len();
        let altitude = location
            .altitude
            .or(self.read(file)?.and_then(|old| old.altitude));
        match self {
            Self::Exif => photo::write(file, location)?,
            Self::QuickTime => video::write(file, location)?,
        }
        ensure!(
            file.metadata()?.len() == size,
            "GPS edit changed file length"
        );
        let Some(actual) = self.read(file)? else {
            bail!("missing location after GPS edit")
        };
        ensure!(
            (location.latitude - actual.latitude).abs() < 1e-6
                && (location.longitude - actual.longitude).abs() < 1e-6
                && altitude.is_none_or(|a| actual.altitude.is_some_and(|b| (a - b).abs() <= 0.01)),
            "GPS tag failed readback"
        );
        Ok(actual)
    }
}

/// A single static position in v3 ExtraMetadata. This is independent of a timed GPS track.
pub struct CameraTag {
    offset: u64,
    pub location: Option<Location>,
    pub has_track: bool,
}

impl CameraTag {
    pub fn read(path: &Path) -> Result<Self> {
        use crate::trailer::{Trailer, Value, fields};
        use anyhow::Context;
        let trailer = Trailer::read(path)?;
        let mut records = trailer.records.iter().filter(|r| r.id == 1);
        let record = records.next().context("missing ExtraMetadata")?;
        ensure!(
            records.next().is_none() && record.format == 1 && record.length <= 1024 * 1024,
            "unexpected ExtraMetadata"
        );
        let metadata = trailer.payload(path, 1)?;
        let msg = fields(&metadata)?;
        ensure!(
            msg.contains(&(2, Value::Bytes(b"Insta360 X5"))),
            "expected X5 metadata"
        );
        if matches!(Format::for_path(path)?, Format::QuickTime) {
            ensure!(
                msg.contains(&(9, Value::Varint(trailer.start))),
                "unexpected video length"
            );
        }
        let mut entries = msg.iter().filter(|(id, _)| *id == 11);
        let Some((_, Value::Bytes(data))) = entries.next() else {
            bail!("missing GPS field 11")
        };
        ensure!(
            entries.next().is_none() && data.len() == 24,
            "unexpected GPS layout"
        );
        // fields() returns slices in the original message. Locate the actual field rather
        // than searching for a run of zeros, which can also appear in unrelated fields.
        let offset = record.offset + (data.as_ptr() as usize - metadata.as_ptr() as usize) as u64;
        let location = if data.iter().all(|&b| b == 0) {
            None
        } else {
            let location = Location {
                latitude: f64::from_le_bytes(data[0..8].try_into()?),
                longitude: f64::from_le_bytes(data[8..16].try_into()?),
                altitude: Some(f64::from_le_bytes(data[16..24].try_into()?)),
            };
            location.validate()?;
            Some(location)
        };
        Ok(Self {
            offset,
            location,
            has_track: trailer.records.iter().any(|r| r.id == 7),
        })
    }

    pub fn write(&self, staged: &mut File, fix: Location) -> Result<()> {
        use std::io::{Seek, SeekFrom, Write};
        fix.validate()?;
        ensure!(
            !self.has_track,
            "timed GPS track present, refusing a conflicting static edit"
        );
        let mut data = [0; 24];
        data[..8].copy_from_slice(&fix.latitude.to_le_bytes());
        data[8..16].copy_from_slice(&fix.longitude.to_le_bytes());
        data[16..].copy_from_slice(&fix.altitude.unwrap_or_default().to_le_bytes());
        ensure!(
            data != [0; 24],
            "all-zero GPS is the camera's empty position"
        );
        staged.seek(SeekFrom::Start(self.offset))?;
        staged.write_all(&data)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn geographic_limits() {
        let pole = Location {
            latitude: -90.,
            longitude: 180.,
            altitude: Some(-32.5),
        };
        assert!(pole.validate().is_ok());
        for outside in [
            Location {
                latitude: 90.01,
                ..pole
            },
            Location {
                longitude: -180.01,
                ..pole
            },
            Location {
                latitude: f64::NAN,
                ..pole
            },
            Location {
                altitude: Some(f64::INFINITY),
                ..pole
            },
        ] {
            assert!(outside.validate().is_err());
        }
    }
}
