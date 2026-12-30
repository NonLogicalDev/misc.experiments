use spheredim_view::{Renderer, Scene};
use std::{env, error::Error, fs, sync::mpsc, time::Instant};

const WIDTH: u32 = 1920;
const HEIGHT: u32 = 1080;
const WARMUP: u32 = 20;
const FRAMES: u32 = 120;
const BYTES_PER_PIXEL: u32 = 4;

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().collect();
    if args.len() != 3 {
        return Err("Usage: probe <points.ply> <poses.json>".into());
    }
    let scene = Scene::parse(&fs::read(&args[1])?, &fs::read(&args[2])?)?;
    pollster::block_on(run(scene))
}

async fn run(scene: Scene) -> Result<(), Box<dyn Error>> {
    #[cfg(target_os = "macos")]
    let backend = wgpu::Backends::METAL;
    #[cfg(target_os = "linux")]
    let backend = wgpu::Backends::VULKAN;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    return Err("The probe supports Metal on macOS and Vulkan on Linux".into());

    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: backend,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: None,
            force_fallback_adapter: false,
        })
        .await?;
    let info = adapter.get_info();
    if info.device_type == wgpu::DeviceType::Cpu {
        return Err(format!("Refusing CPU adapter: {}", info.name).into());
    }
    println!(
        "Adapter: {} ({:?}, {:?})",
        info.name, info.backend, info.device_type
    );
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor::default())
        .await?;
    let format = wgpu::TextureFormat::Rgba8UnormSrgb;
    let texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("probe offscreen target"),
        size: wgpu::Extent3d {
            width: WIDTH,
            height: HEIGHT,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let target = texture.create_view(&wgpu::TextureViewDescriptor::default());
    let mut renderer = Renderer::new(&device, format, &scene);
    let mut frame = |index: u32| {
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("probe frame"),
        });
        let yaw = index as f32 * std::f32::consts::TAU / FRAMES as f32;
        renderer.draw(
            &queue,
            &mut encoder,
            &target,
            WIDTH,
            HEIGHT,
            yaw,
            0.45,
            1.0,
            true,
        );
        queue.submit([encoder.finish()]);
    };
    for i in 0..WARMUP {
        frame(i);
    }
    device.poll(wgpu::PollType::wait_indefinitely())?;
    let started = Instant::now();
    for i in 0..FRAMES {
        frame(i);
    }
    device.poll(wgpu::PollType::wait_indefinitely())?;
    let elapsed = started.elapsed();
    println!("Warmup: {WARMUP} frames; measured: {FRAMES} frames at {WIDTH}x{HEIGHT}");
    println!(
        "Elapsed: {:.3} ms; mean: {:.3} ms/frame; throughput: {:.2} frames/s",
        elapsed.as_secs_f64() * 1000.0,
        elapsed.as_secs_f64() * 1000.0 / f64::from(FRAMES),
        f64::from(FRAMES) / elapsed.as_secs_f64()
    );

    // 1920 RGBA pixels are 7680 bytes, exactly aligned to wgpu's 256-byte rule.
    let row_bytes = WIDTH * BYTES_PER_PIXEL;
    let buffer = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("probe readback"),
        size: u64::from(row_bytes) * u64::from(HEIGHT),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("probe copy"),
    });
    encoder.copy_texture_to_buffer(
        wgpu::TexelCopyTextureInfo {
            texture: &texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        wgpu::TexelCopyBufferInfo {
            buffer: &buffer,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(row_bytes),
                rows_per_image: Some(HEIGHT),
            },
        },
        wgpu::Extent3d {
            width: WIDTH,
            height: HEIGHT,
            depth_or_array_layers: 1,
        },
    );
    queue.submit([encoder.finish()]);
    let (sender, receiver) = mpsc::channel();
    buffer
        .slice(..)
        .map_async(wgpu::MapMode::Read, move |result| {
            let _ = sender.send(result);
        });
    device.poll(wgpu::PollType::wait_indefinitely())?;
    receiver.recv()??;
    let mapped = buffer.slice(..).get_mapped_range();
    let reference = &mapped[..4];
    let distinct = mapped
        .chunks_exact(4)
        .filter(|pixel| *pixel != reference)
        .count();
    drop(mapped);
    buffer.unmap();
    if distinct == 0 {
        return Err("Validation failed: rendered image is uniform".into());
    }
    println!(
        "Readback validation: {distinct} pixels differ from the first pixel (outside timed interval)"
    );
    Ok(())
}
