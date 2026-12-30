//! Match the sensor clock to the encoded frame sequence. Split recordings can have
//! hundreds of extra exposure rows before their first displayed frame.
use crate::{
    motion::{ImuFormat, Motion},
    trailer::{Value, fields},
};
use anyhow::{Context, Result, ensure};
use std::io::{BufWriter, Write};

pub struct Timeline {
    start: u64,
    rows: Vec<(u64, f64)>,
    fps: f64,
}
impl Timeline {
    pub fn new(meta: &[u8], exposures: &[u8], count: usize, fps: f64) -> Result<Self> {
        Self::read(meta, exposures, Some(count), fps)
    }

    // Quick Look has presentation timestamps but no probed frame count.
    // Fit the exposure cadence to the nearest integer or 1000/1001 video rate.
    pub fn for_preview(meta: &[u8], exposures: &[u8]) -> Result<Self> {
        let mut timeline = Self::read(meta, exposures, None, 1.)?;
        let n = timeline.rows.len();
        ensure!(n > 0, "missing preview exposures");
        if n > 1 {
            let rate = (n - 1) as f64 / timeline.seconds(n - 1);
            let integer = rate.round();
            let fractional = integer * 1000. / 1001.;
            timeline.fps = if (rate - fractional).abs() < (rate - integer).abs() {
                fractional
            } else {
                integer
            };
        }
        Ok(timeline)
    }

    fn read(meta: &[u8], exposures: &[u8], count: Option<usize>, fps: f64) -> Result<Self> {
        let meta = fields(meta)?;
        let format = ImuFormat::read(&meta)?;
        let start = meta
            .iter()
            .find_map(|v| match v {
                (24, Value::Varint(t)) => Some(*t),
                _ => None,
            })
            .context("missing first-frame timestamp")?;
        let start = format.micros(start)?;
        let mut rows = Vec::new();
        if !exposures.is_empty() {
            ensure!(
                exposures.len().is_multiple_of(16),
                "partial exposure record"
            );
            for chunk in exposures.as_chunks::<16>().0 {
                let t = format.micros(u64::from_le_bytes(chunk[..8].try_into()?))?;
                if rows.is_empty() && t != start {
                    continue;
                }
                let duration = f64::from_le_bytes(chunk[8..].try_into()?);
                ensure!(
                    duration.is_finite()
                        && duration >= 0.
                        && rows.last().is_none_or(|&(last, _)| t > last),
                    "invalid exposure series"
                );
                rows.push((t, duration));
                if Some(rows.len()) == count {
                    break;
                }
            }
        }
        ensure!(
            count.is_none_or(|n| rows.len() == n || (exposures.is_empty() && n == 1)),
            "exposures do not cover the displayed frames"
        );
        Ok(Self { start, rows, fps })
    }
    pub fn seconds(&self, frame: usize) -> f64 {
        self.rows
            .get(frame)
            .map_or(0., |(t, _)| (t - self.start) as f64 * 1e-6)
    }
    pub fn preview_time(&self, pts: f64) -> f64 {
        if self.rows.is_empty() {
            return 0.;
        }
        let frame = ((pts * self.fps).round() as usize).min(self.rows.len() - 1);
        self.seconds(frame)
    }
    pub fn csv(&self, motion: &Motion, out: impl Write) -> Result<()> {
        let mut out = BufWriter::new(out);
        writeln!(
            out,
            "frame,pts_s,camera_us,motion_time_s,exposure_s,qw,qx,qy,qz"
        )?;
        for i in 0..self.rows.len().max(1) {
            let pts = i as f64 / self.fps;
            let time = self.seconds(i);
            let [w, x, y, z] = motion.quaternion(time);
            let us = self.rows.get(i).map_or(self.start, |row| row.0);
            let exposure = self
                .rows
                .get(i)
                .map(|row| row.1.to_string())
                .unwrap_or_default();
            writeln!(
                out,
                "{i},{pts:.9},{us},{time:.9},{exposure},{w:.10},{x:.10},{y:.10},{z:.10}"
            )?;
        }
        out.flush()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn physical_imu_and_exposure_timestamps_share_a_millisecond_clock() {
        let meta = [192, 1, 100, 0xf0, 3, 0];
        let mut rows = vec![];
        for stamp in [60_u64, 100, 140, 180] {
            rows.extend(stamp.to_le_bytes());
            rows.extend(0.005f64.to_le_bytes());
        }
        let timeline = Timeline::for_preview(&meta, &rows).unwrap();
        assert_eq!(timeline.start, 100000);
        assert_eq!(timeline.rows[1], (140000, 0.005));
        assert_eq!(timeline.fps, 25.);
        assert!((timeline.preview_time(0.08) - 0.08).abs() < 1e-10);
        rows[..8].copy_from_slice(&u64::MAX.to_le_bytes());
        assert!(Timeline::for_preview(&meta, &rows).is_err());
    }

    #[test]
    fn skip_preroll_and_use_the_measured_clock() {
        let mut b = vec![];
        for t in [1u64, 2, 10, 33376, 66743, 100109] {
            b.extend(t.to_le_bytes());
            b.extend(0.001f64.to_le_bytes());
        }
        let meta = [192, 1, 10, 0xf0, 3, 1];
        let preview = Timeline::for_preview(&meta, &b).unwrap();
        assert_eq!(preview.fps, 30_000. / 1001.);
        assert!((preview.preview_time(0.1) - 0.100099).abs() < 1e-9);
        assert!(Timeline::for_preview(&meta, &[]).is_err());
        let timeline = Timeline::new(&meta, &b, 3, 30.).unwrap();
        assert_eq!(timeline.rows.len(), 3);
        assert!((timeline.seconds(2) - 0.066733).abs() < 1e-9);
        assert!(Timeline::new(&meta, &b, 5, 30.).is_err());
        assert!(Timeline::new(&[192, 1, 4], &b, 1, 30.).is_err());
    }
}
