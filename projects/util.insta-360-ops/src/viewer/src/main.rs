#[cfg(target_os = "linux")]
mod folder;
#[cfg_attr(target_os = "linux", allow(dead_code))]
mod lens;

#[cfg(target_os = "macos")]
include!("macos.rs");

#[cfg(target_os = "linux")]
mod linux;

#[cfg(target_os = "linux")]
fn main() -> eframe::Result {
    linux::run()
}
