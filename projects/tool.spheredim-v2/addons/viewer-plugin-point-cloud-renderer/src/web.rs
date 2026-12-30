use crate::{Renderer, Scene};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;
use wgpu::CurrentSurfaceTexture;

#[wasm_bindgen]
pub struct Viewer {
    renderer: Renderer,
    look_center: glam::Vec3,
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    device: wgpu::Device,
    queue: wgpu::Queue,
    canvas: HtmlCanvasElement,
}

#[wasm_bindgen(js_name = createViewer)]
pub async fn create_viewer(
    canvas: HtmlCanvasElement,
    ply: Vec<u8>,
    poses: Vec<u8>,
) -> Result<Viewer, JsError> {
    console_error_panic_hook::set_once();
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::BROWSER_WEBGPU,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    let surface = instance.create_surface(wgpu::SurfaceTarget::Canvas(canvas.clone()))?;
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            compatible_surface: Some(&surface),
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
        })
        .await?;
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor::default())
        .await?;
    let config = surface
        .get_default_config(&adapter, canvas.width().max(1), canvas.height().max(1))
        .ok_or_else(|| JsError::new("Browser returned no usable WebGPU surface format"))?;
    surface.configure(&device, &config);
    let scene = Scene::parse(&ply, &poses).map_err(|e| JsError::new(&e))?;
    let renderer = Renderer::new(&device, config.format, &scene);
    Ok(Viewer {
        look_center: renderer.center,
        renderer,
        surface,
        config,
        device,
        queue,
        canvas,
    })
}

#[wasm_bindgen]
impl Viewer {
    #[wasm_bindgen(js_name=selectCamera)]
    pub fn select_camera(&mut self, index: u32, connected: bool, follow: bool) {
        self.renderer
            .select_camera(Some(index as usize), connected, follow);
    }
    #[wasm_bindgen(js_name = beginLook)]
    pub fn begin_look(&mut self) {
        self.look_center = self.renderer.center;
    }

    // Move the orbit pivot so the new heading passes through the same eye.
    pub fn retarget(&mut self, yaw0: f32, pitch0: f32, yaw: f32, pitch: f32) {
        let before = self.renderer.orbit_offset(yaw0, pitch0, 1.);
        let after = self.renderer.orbit_offset(yaw, pitch, 1.);
        self.renderer.center = self.look_center + (before - after);
    }

    pub fn draw(
        &mut self,
        width: u32,
        height: u32,
        yaw: f32,
        pitch: f32,
        vertical_fov: f32,
        track: bool,
        point_size: f32,
        circle: bool,
    ) -> Result<(), JsError> {
        if width == 0 || height == 0 {
            return Ok(());
        }
        let limit = self.device.limits().max_texture_dimension_2d;
        let (width, height) = (width.min(limit), height.min(limit));
        if (width, height) != (self.config.width, self.config.height) {
            self.canvas.set_width(width);
            self.canvas.set_height(height);
            self.config.width = width;
            self.config.height = height;
            self.surface.configure(&self.device, &self.config);
        }
        let frame = match self.surface.get_current_texture() {
            CurrentSurfaceTexture::Success(frame) | CurrentSurfaceTexture::Suboptimal(frame) => {
                frame
            }
            CurrentSurfaceTexture::Occluded | CurrentSurfaceTexture::Timeout => return Ok(()),
            CurrentSurfaceTexture::Outdated => {
                self.surface.configure(&self.device, &self.config);
                return Ok(());
            }
            _ => return Err(JsError::new("WebGPU surface unavailable")),
        };
        let view = frame.texture.create_view(&Default::default());
        let mut encoder = self.device.create_command_encoder(&Default::default());
        // Browser zoom changes only the projection. Keep orbit distance fixed.
        self.renderer.vertical_fov = Some(vertical_fov.clamp(1., 170.));
        self.renderer.point_size = point_size;
        self.renderer.circle = circle;
        self.renderer.draw(
            &self.queue,
            &mut encoder,
            &view,
            width,
            height,
            yaw,
            pitch,
            1.,
            track,
        );
        self.queue.submit([encoder.finish()]);
        frame.present();
        Ok(())
    }
}
