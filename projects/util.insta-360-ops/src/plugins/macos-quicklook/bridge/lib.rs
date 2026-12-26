//! C ABI used by the Quick Look extension. The handle owns decoded data and
//! retains no borrowed C buffers or open file descriptors.
use anyhow::{Result, ensure};
use insta360_core::{
    motion::{self, Motion},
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

fn open(path: &Path) -> Result<(Preview, [f32; 23])> {
    let t = Trailer::read(path)?;
    let meta = t.payload(path, 1)?;
    let photo = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("insp"));
    let rig = Rig::new(&meta, photo)?;
    let timeline = if photo {
        Timeline::new(&meta, &[], 1, 1.)?
    } else {
        ensure!(
            // Rig::new already requires a dual calibration. The LRV reader repacks its halves in track order.
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("lrv"))
                || fields(&meta)?.contains(&(80, Value::Varint(1))),
            "unsupported lens order"
        );
        Timeline::for_preview(&meta, &t.payload(path, 4)?)?
    };
    Ok((
        Preview {
            motion: motion::load(path)?,
            timeline,
        },
        rig.shader_parameters(),
    ))
}

/// Return null on failure. On success the caller owns the handle.
///
/// # Safety
/// Supply a terminated UTF-8 path and writable storage for 23 floats.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn x5_open(path: *const c_char, out: *mut f32) -> *mut c_void {
    if path.is_null() || out.is_null() {
        return ptr::null_mut();
    }
    catch_unwind(|| {
        let Ok(name) = (unsafe { CStr::from_ptr(path) }).to_str() else {
            return ptr::null_mut();
        };
        let Ok((state, params)) = open(Path::new(name)) else {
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
