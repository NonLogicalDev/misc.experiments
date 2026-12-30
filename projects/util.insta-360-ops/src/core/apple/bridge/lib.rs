//! C ABI used by the Quick Look extension. The handle owns decoded data and
//! retains no borrowed C buffers or open file descriptors.
use anyhow::{Result, ensure};
use insta360_core::{
    motion::{self, Motion},
    pair,
    stitch::Rig,
    timing::Timeline,
    trailer::{Trailer, Value, fields},
};
use std::{
    ffi::{CStr, c_char, c_void},
    panic::catch_unwind,
    path::Path,
    ptr,
};

struct Preview {
    motion: Motion,
    timeline: Timeline,
}

fn open(path: &Path, split: bool) -> Result<(Preview, [f32; 23])> {
    if split {
        let [_, rear] = pair::paths(path).ok_or_else(|| anyhow::anyhow!("missing X3 pair"))?;
        pair::validate(path, &rear)?;
    }
    let t = Trailer::read(path)?;
    let meta = t.payload(path, 1)?;
    let photo = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("insp"));
    let proxy = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("lrv"));
    let rig = Rig::new(&meta, photo || proxy)?;
    let timeline = if photo {
        Timeline::new(&meta, &[], 1, 1.)?
    } else {
        let metadata = fields(&meta)?;
        // LRV already repacks its two image halves into forward-first order.
        if !split && !proxy {
            ensure!(
                !metadata.contains(&(2, Value::Bytes(b"Insta360 X3")))
                    && (metadata.contains(&(80, Value::Varint(1)))
                        || (metadata.contains(&(2, Value::Bytes(b"Insta360 X4")))
                            && metadata.contains(&(80, Value::Varint(2))))),
                "unsupported lens order"
            );
        }
        Timeline::for_preview(&meta, &t.payload(path, 4)?)?
    };
    let mut params = rig.shader_parameters();
    if proxy {
        params[22] = 0.;
    }
    Ok((
        Preview {
            motion: motion::load_from(path, &t, &meta)?,
            timeline,
        },
        params,
    ))
}

/// Switch between 00 and 10 without allocating a C string across the ABI.
/// This resolves a candidate name only. Opening a split rig verifies both files.
///
/// # Safety
/// Supply a writable, NUL-terminated UTF-8 path.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn x5_peer(path: *mut c_char) -> i32 {
    if path.is_null() {
        return 0;
    }
    catch_unwind(|| {
        let Ok(name) = (unsafe { CStr::from_ptr(path) }).to_str() else {
            return 0;
        };
        let selected = Path::new(name);
        let Some([front, rear]) = pair::paths(selected) else {
            return 0;
        };
        let (role, peer) = if selected == front {
            (1, rear)
        } else {
            (2, front)
        };
        let bytes = peer.as_os_str().as_encoded_bytes();
        if bytes.len() != name.len() {
            return 0;
        }
        // The terminator stays in place. Both path buffers have the same length.
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), path.cast(), bytes.len());
        }
        role
    })
    .unwrap_or(0)
}

/// Return null on failure. On success the caller owns the handle.
///
/// # Safety
/// Supply a terminated UTF-8 path and writable storage for 23 floats.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn x5_open(path: *const c_char, out: *mut f32) -> *mut c_void {
    unsafe { x5_open_video(path, 0, out) }
}

/// # Safety
/// Same contract as x5_open. Pass the primary file of a split pair.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn x5_open_video(
    path: *const c_char,
    split: i32,
    out: *mut f32,
) -> *mut c_void {
    if path.is_null() || out.is_null() {
        return ptr::null_mut();
    }
    catch_unwind(|| {
        let Ok(name) = (unsafe { CStr::from_ptr(path) }).to_str() else {
            return ptr::null_mut();
        };
        let Ok((state, params)) = open(Path::new(name), split != 0) else {
            return ptr::null_mut();
        };
        unsafe {
            out.cast::<[f32; 23]>().write(params);
        }
        Box::into_raw(Box::new(state)).cast()
    })
    .unwrap_or(ptr::null_mut())
}

/// # Safety
/// Pass a live handle and writable storage for nine row-major floats.
/// The handle may be shared across reads but must stay alive throughout.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn x5_rotation(handle: *const c_void, seconds: f64, out: *mut f32) {
    if out.is_null() {
        return;
    }
    let identity = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
    let matrix = catch_unwind(|| {
        if handle.is_null() || !seconds.is_finite() {
            return identity;
        }
        let state = unsafe { &*handle.cast::<Preview>() };
        let t = state.timeline.preview_time(seconds);
        state.motion.rotation(t).map(|row| row.map(|v| v as f32))
    })
    .unwrap_or(identity);
    unsafe {
        out.cast::<[[f32; 3]; 3]>().write(matrix);
    }
}

/// # Safety
/// Close each non-null handle once after all readers finish.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn x5_close(handle: *mut c_void) {
    if !handle.is_null() {
        // Preview only owns vectors of numbers, with no user-provided destructors.
        unsafe {
            drop(Box::from_raw(handle.cast::<Preview>()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switch_companion_in_place() {
        let mut name = *b"VID_20250101_120000_00_001.insv\0";
        let initial = name;
        unsafe {
            assert_eq!(x5_peer(name.as_mut_ptr().cast()), 1);
            assert_eq!(&name, b"VID_20250101_120000_10_001.insv\0");
            assert_eq!(x5_peer(name.as_mut_ptr().cast()), 2);
            assert_eq!(x5_peer(ptr::null_mut()), 0);
        }
        assert_eq!(name, initial);
    }

    #[test]
    fn failed_open_preserves_output_and_null_pose_is_identity() {
        let mut params = [42.; 23];
        let mut r = [0.; 9];
        unsafe {
            assert!(x5_open(c"".as_ptr(), params.as_mut_ptr()).is_null());
            assert!(x5_open(ptr::null(), params.as_mut_ptr()).is_null());
            x5_rotation(ptr::null(), 0., r.as_mut_ptr());
            x5_close(ptr::null_mut());
        }
        assert_eq!(params, [42.; 23]);
        assert_eq!(r, [1., 0., 0., 0., 1., 0., 0., 0., 1.]);
    }
}
