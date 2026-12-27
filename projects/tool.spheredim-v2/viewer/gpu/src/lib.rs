mod data;
mod renderer;
pub use renderer::{Renderer, Scene};

#[cfg(all(not(target_arch = "wasm32"), feature = "desktop"))]
pub mod desktop;
#[cfg(target_arch = "wasm32")]
mod web;
