//! Decode ahead on a bounded queue. A seek replaces the queue, so a late
//! frame from the old position can never overwrite the new selection.
use anyhow::{Context, Result, bail, ensure};
use insta360_core::{
    media::poster_nv12,
    motion::{self, Motion},
    stitch::Rig,
    timing::Timeline,
    trailer::{Trailer, Value, fields},
};
use std::{
    ffi::{CStr, CString, c_char, c_int, c_void},
    path::{Path, PathBuf},
    ptr,
    sync::{
        Arc,
        mpsc::{self, Receiver, Sender, SyncSender},
    },
    thread,
};

type Handle = *mut c_void;
unsafe extern "C" {
    fn iv_open(
        out: *mut Handle,
        path: *const c_char,
        photo: c_int,
        dual: c_int,
        hardware: c_int,
        duration: *mut f64,
        rotation: *mut i32,
    ) -> c_int;
    fn iv_close(reader: Handle);
    fn iv_seek(reader: Handle, seconds: f64) -> c_int;
    fn iv_next(
        reader: Handle,
        index: c_int,
        out: *mut Handle,
        pts: *mut f64,
        w: *mut i32,
        h: *mut i32,
    ) -> c_int;
    fn iv_map(frame: Handle);
    fn iv_release(frame: Handle);
    fn iv_error(code: c_int, msg: *mut c_char, len: usize);
    fn iv_upload(frame: Handle, textures: *const u32, color: *mut f32) -> c_int;
}

fn check(rc: i32) -> Result<i32> {
    if rc < 0 {
        let mut msg = [0; 128];
        unsafe {
            iv_error(rc, msg.as_mut_ptr(), msg.len());
            bail!("{}", CStr::from_ptr(msg.as_ptr()).to_string_lossy())
        }
    }
    Ok(rc)
}
struct Reader(Handle);
impl Drop for Reader {
    fn drop(&mut self) {
        unsafe { iv_close(self.0) }
    }
}

pub struct Frame(Handle);
// The decoder transfers sole ownership of a refcounted AVFrame to the UI.
// No OpenGL objects are created or accessed on the worker.
unsafe impl Send for Frame {}
impl Drop for Frame {
    fn drop(&mut self) {
        unsafe { iv_release(self.0) }
    }
}
impl Frame {
    pub unsafe fn upload(&self, textures: [u32; 3], color: &mut [f32; 6]) -> Result<&'static str> {
        match check(unsafe { iv_upload(self.0, textures.as_ptr(), color.as_mut_ptr()) })? {
            3 => Ok("VA-API · DMA-BUF"),
            2 => Ok("VA-API · upload"),
            _ => Ok("Software · upload"),
        }
    }
}

#[repr(i32)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Layout {
    Sphere,
    Packed,
    Dual,
    Flat,
}
impl Layout {
    fn detect(ext: &str, w: i32, h: i32) -> Result<Self> {
        ensure!(
            w > 0 && h > 0 && w <= 16384 && h <= 16384,
            "Invalid frame size {w}×{h}"
        );
        Ok(match ext {
            "insv" => {
                ensure!(w == h, "Expected two square X5 tracks");
                Self::Dual
            }
            "lrv" if (w, h) == (1664, 832) => Self::Packed,
            "lrv" => Self::Flat,
            _ => {
                ensure!(w == 2 * h, "Expected a 2:1 panorama, got {w}×{h}");
                if ext == "insp" {
                    Self::Packed
                } else {
                    Self::Sphere
                }
            }
        })
    }
    pub fn camera(self) -> bool {
        matches!(self, Self::Packed | Self::Dual)
    }
}

pub struct Camera {
    pub params: [f32; 23],
    tracking: Option<(Timeline, Motion)>,
    pub warning: Option<String>,
}
pub type Matrix = [[f64; 3]; 3];
pub const IDENTITY: Matrix = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
impl Camera {
    fn read(path: &Path, t: &Trailer, ext: &str) -> Result<Self> {
        let meta = t.payload(path, 1)?;
        let params = Rig::new(&meta, ext != "insv")?.shader_parameters();
        if ext == "insv" {
            ensure!(
                fields(&meta)?.contains(&(80, Value::Varint(1))),
                "Unsupported X5 lens order"
            );
        }
        let tracking = (|| -> Result<_> {
            let timeline = if ext == "insp" {
                Timeline::new(&meta, &[], 1, 1.)?
            } else {
                Timeline::for_preview(&meta, &t.payload(path, 4)?)?
            };
            Ok((timeline, motion::load_from(path, t, &meta)?))
        })();
        let warning = tracking
            .as_ref()
            .err()
            .map(|e| format!("Stabilization unavailable · {e:#}"));
        Ok(Self {
            params,
            tracking: tracking.ok(),
            warning,
        })
    }
    pub fn pose(&self, seconds: f64) -> Matrix {
        self.tracking
            .as_ref()
            .map_or(IDENTITY, |(t, m)| m.rotation(t.preview_time(seconds)))
    }
}

pub enum Pixels {
    Poster(Vec<u8>),
    Original(Frame, Option<Frame>),
}
pub struct Picture {
    pub pixels: Pixels,
    pub layout: Layout,
    pub size: [i32; 2],
    pub pts: f64,
    pub duration: f64,
    pub rotation: i32,
    pub camera: Option<Arc<Camera>>,
}

impl Reader {
    fn next(&self, index: i32) -> Result<Option<(Frame, f64, [i32; 2])>> {
        let mut frame = Frame(ptr::null_mut());
        let (mut pts, mut w, mut h) = (0., 0, 0);
        let rc = check(unsafe { iv_next(self.0, index, &mut frame.0, &mut pts, &mut w, &mut h) })?;
        Ok((rc > 0).then_some((frame, pts, [w, h])))
    }

    fn pair(&self, dual: bool, target: f64) -> Result<Option<(Pixels, f64, [i32; 2])>> {
        while let Some((front, pts, size)) = self.next(0)? {
            let rear = if dual {
                let (rear, other, dimensions) = self.next(1)?.context("Missing rear lens frame")?;
                ensure!(
                    dimensions == size && (pts - other).abs() < 0.002,
                    "X5 tracks out of sync at {pts:.3}s"
                );
                Some(rear)
            } else {
                None
            };
            if pts + 0.0005 >= target {
                unsafe {
                    iv_map(front.0);
                    if let Some(other) = &rear {
                        iv_map(other.0)
                    }
                }
                return Ok(Some((Pixels::Original(front, rear), pts, size)));
            }
        }
        Ok(None)
    }
}

type Output = SyncSender<Result<Picture>>;
pub struct Stream {
    pub frames: Receiver<Result<Picture>>,
    seek: Sender<(f64, Output)>,
}
impl Stream {
    pub fn open(path: PathBuf) -> Self {
        let (send, frames) = mpsc::sync_channel(2);
        let (seek, requests) = mpsc::channel();
        thread::spawn(move || {
            let mut send = send;
            if let Err(e) = decode(&path, &mut send, requests) {
                let _ = send.send(Err(e));
            }
        });
        Self { frames, seek }
    }
    pub fn seek(&mut self, time: f64) {
        let (send, frames) = mpsc::sync_channel(2);
        let _ = self.seek.send((time, send));
        self.frames = frames;
    }
}

fn decode(path: &Path, out: &mut Output, requests: Receiver<(f64, Output)>) -> Result<()> {
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let photo = matches!(ext.as_str(), "insp" | "jpg" | "jpeg");
    ensure!(
        photo || matches!(ext.as_str(), "insv" | "mp4" | "mov" | "lrv"),
        "Open an INSP, INSV, LRV, JPEG, MOV or MP4"
    );
    let dual = ext == "insv";
    let filename = CString::new(std::path::absolute(path)?.as_os_str().as_encoded_bytes())?;
    let mut metadata = matches!(ext.as_str(), "insp" | "insv" | "lrv").then(|| {
        let (path, ext, tx) = (path.to_owned(), ext.clone(), out.clone());
        thread::spawn(move || -> Result<Camera> {
            let t = Trailer::read(&path)?;
            if ext != "lrv"
                && let Ok((width, bytes)) = poster_nv12(&path, &t)
            {
                let _ = tx.try_send(Ok(Picture {
                    layout: Layout::Sphere,
                    pixels: Pixels::Poster(bytes),
                    size: [width as i32, width as i32 / 2],
                    pts: 0.,
                    duration: 0.,
                    rotation: 0,
                    camera: None,
                }));
            }
            Camera::read(&path, &t, &ext)
        })
    });
    let (mut duration, mut rotation) = (0., 0);
    let mut first = None;
    let mut reader = Reader(ptr::null_mut());
    let use_va = std::env::var_os("INSTA360_SOFTWARE").is_none();
    for hw in [true, false] {
        if hw && !use_va {
            continue;
        }
        reader = Reader(ptr::null_mut());
        let attempt = check(unsafe {
            iv_open(
                &mut reader.0,
                filename.as_ptr(),
                photo.into(),
                dual.into(),
                hw.into(),
                &mut duration,
                &mut rotation,
            )
        })
        .and_then(|_| reader.pair(dual, 0.))
        .and_then(|p| p.context("No video frame"));
        match attempt {
            Ok(frame) => {
                first = Some(frame);
                break;
            }
            Err(e) if hw => eprintln!("VA-API unavailable ({e:#}), retrying in software"),
            Err(e) => return Err(e),
        }
    }
    let mut camera = None;
    let mut target = 0.;
    loop {
        let item = if first.is_some() {
            first.take()
        } else {
            reader.pair(dual, target)?
        };
        if let Some((pixels, pts, size)) = item {
            let layout = Layout::detect(&ext, size[0], size[1])?;
            if let Some(job) = metadata.take()
                && layout.camera()
            {
                camera = Some(Arc::new(
                    job.join()
                        .map_err(|_| anyhow::anyhow!("Camera reader failed"))??,
                ));
            }
            target = 0.;
            let sent = out.send(Ok(Picture {
                pixels,
                layout,
                size,
                pts,
                duration,
                rotation,
                camera: camera.clone(),
            }));
            if photo {
                return Ok(());
            }
            if sent.is_ok() {
                continue;
            }
        }
        // EOF or cancelled queue. Close the old sender before sleeping so
        // playback can recognize EOF without destroying the open decoder.
        *out = mpsc::sync_channel(0).0;
        let Ok(mut request) = requests.recv() else {
            return Ok(());
        };
        for newer in requests.try_iter() {
            request = newer;
        }
        (target, *out) = request;
        check(unsafe { iv_seek(reader.0, target) })?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn classify_camera_layouts() {
        assert_eq!(Layout::detect("lrv", 1664, 832).unwrap(), Layout::Packed);
        assert_eq!(Layout::detect("lrv", 1920, 1080).unwrap(), Layout::Flat);
        assert_eq!(Layout::detect("insv", 3840, 3840).unwrap(), Layout::Dual);
        assert!(Layout::detect("insv", 7680, 3840).is_err());
        assert!(Layout::detect("jpg", 16, 9).is_err());
        assert_eq!(Layout::detect("insp", 11904, 5952).unwrap(), Layout::Packed);
    }

    #[test]
    #[ignore = "requires X5_VIDEO and an FFmpeg decoder"]
    fn dual_lens_seek_and_replay() -> Result<()> {
        let path = std::env::var_os("X5_VIDEO").context("Set X5_VIDEO")?;
        let mut stream = Stream::open(path.into());
        let receive = |stream: &Stream| -> Result<Picture> {
            loop {
                let p = stream
                    .frames
                    .recv_timeout(std::time::Duration::from_secs(10))??;
                if matches!(p.pixels, Pixels::Original(..)) {
                    return Ok(p);
                }
            }
        };
        let first = receive(&stream)?;
        assert_eq!(first.layout, Layout::Dual);
        assert!(first.camera.as_ref().unwrap().warning.is_none());
        assert!(first.duration > 1.);
        assert!(first.pts.abs() < 0.001);
        let mid = first.duration * 0.5;
        stream.seek(mid);
        let result = receive(&stream)?;
        assert!((result.pts - mid).abs() < 0.1);
        assert!(receive(&stream)?.pts > result.pts);
        stream.seek(mid * 0.7);
        stream.seek(0.);
        assert!(receive(&stream)?.pts.abs() < 0.001);
        Ok(())
    }
}
