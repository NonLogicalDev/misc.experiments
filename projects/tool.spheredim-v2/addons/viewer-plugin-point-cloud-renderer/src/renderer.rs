pub use crate::data::Scene;
use crate::data::Vertex;
use bytemuck::{Pod, Zeroable};
use glam::{Mat4, Vec3};
use wgpu::util::DeviceExt;

const SHADER: &str = r#"
struct Camera { matrix: mat4x4<f32>, viewport: vec2<f32>, point_size: f32, circle: u32 };
@group(0) @binding(0) var<uniform> camera: Camera;
struct Out {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec3<f32>,
    @location(1) radial: vec2<f32>,
};
fn sprite(position: vec3<f32>, color: vec3<f32>, index: u32, size: f32, circle: bool) -> Out {
    let corners = array<vec2<f32>, 4>(vec2(-1.,-1.), vec2(1.,-1.), vec2(-1.,1.), vec2(1.,1.));
    let clip = camera.matrix * vec4(position, 1.);
    let offset = corners[index] * (size / camera.viewport) * clip.w;
    return Out(clip + vec4(offset, 0., 0.), color, select(vec2(0.), corners[index], circle));
}
@vertex fn point(@location(0) position: vec3<f32>, @location(1) color: vec4<f32>, @builtin(vertex_index) index: u32) -> Out {
    return sprite(position, color.rgb, index, camera.point_size, camera.circle != 0u);
}
@vertex fn pose(@location(0) position: vec3<f32>, @location(1) color: vec4<f32>, @builtin(vertex_index) index: u32) -> Out {
    return sprite(position, color.rgb, index, 4., false);
}
@vertex fn line(@location(0) position: vec3<f32>, @location(1) color: vec4<f32>) -> Out {
    return Out(camera.matrix * vec4(position, 1.), color.rgb, vec2(0.));
}
@vertex fn marker(@location(0) position: vec3<f32>, @builtin(vertex_index) index: u32) -> Out {
    return sprite(position, vec3(1.,0.76,0.28), index, 10., false);
}
@fragment fn fragment(input: Out) -> @location(0) vec4<f32> {
    if dot(input.radial, input.radial) > 1. { discard; }
    return vec4(input.color, 1.);
}
"#;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct CameraUniform {
    matrix: [[f32; 4]; 4],
    viewport: [f32; 2],
    point_size: f32,
    circle: u32,
}

/// Resident point cloud and trajectory renderer shared by native and web hosts.
pub struct Renderer {
    device: wgpu::Device,
    depth: Option<(u32, u32, wgpu::TextureView)>,
    cameras: Vec<Vec3>,
    selected: Option<usize>,
    connected: bool,
    follow: bool,
    marker: wgpu::RenderPipeline,
    point_buffer: wgpu::Buffer,
    point_count: u32,
    track_buffer: wgpu::Buffer,
    track_count: u32,
    camera_buffer: wgpu::Buffer,
    camera_bind_group: wgpu::BindGroup,
    point_pipeline: wgpu::RenderPipeline,
    pose_pipeline: wgpu::RenderPipeline,
    pub(crate) point_size: f32,
    pub(crate) circle: bool,
    track_pipeline: wgpu::RenderPipeline,
    pub(crate) center: Vec3,
    pub(crate) vertical_fov: Option<f32>,
    radius: f32,
}

impl Renderer {
    pub fn select_camera(&mut self, index: Option<usize>, connected: bool, follow: bool) {
        self.selected = index.filter(|i| *i < self.cameras.len());
        self.connected = connected;
        self.follow = follow;
    }
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat, scene: &Scene) -> Self {
        let buffer = |label, vertices: &[Vertex]| {
            // A nonempty allocation keeps empty scenes valid across backends.
            let zero = [Vertex::zeroed()];
            device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some(label),
                contents: bytemuck::cast_slice(if vertices.is_empty() { &zero } else { vertices }),
                usage: wgpu::BufferUsages::VERTEX,
            })
        };
        let point_buffer = buffer("scene points", &scene.points);
        let track_buffer = buffer("camera track", &scene.track);
        let camera_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("scene camera"),
            size: std::mem::size_of::<CameraUniform>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("camera layout"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let camera_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("camera bind group"),
            layout: &layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: camera_buffer.as_entire_binding(),
            }],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("scene layout"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("scene shader"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });
        const ATTRIBUTES: [wgpu::VertexAttribute; 2] =
            wgpu::vertex_attr_array![0 => Float32x3, 1 => Unorm8x4];
        let pipeline = |label, entry, topology, step_mode| {
            let depth_test = matches!(entry, "point" | "pose");
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &shader,
                    entry_point: Some(entry),
                    compilation_options: Default::default(),
                    buffers: &[wgpu::VertexBufferLayout {
                        array_stride: std::mem::size_of::<Vertex>() as u64,
                        step_mode,
                        attributes: &ATTRIBUTES,
                    }],
                },
                primitive: wgpu::PrimitiveState {
                    topology,
                    ..Default::default()
                },
                depth_stencil: Some(wgpu::DepthStencilState {
                    format: wgpu::TextureFormat::Depth24Plus,
                    depth_write_enabled: Some(depth_test),
                    // Always display the trajectory over scene geometry.
                    depth_compare: Some(if depth_test {
                        wgpu::CompareFunction::Less
                    } else {
                        wgpu::CompareFunction::Always
                    }),
                    stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: wgpu::MultisampleState::default(),
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some("fragment"),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format,
                        blend: None,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let point_pipeline = pipeline(
            "point pipeline",
            "point",
            wgpu::PrimitiveTopology::TriangleStrip,
            wgpu::VertexStepMode::Instance,
        );
        let track_pipeline = pipeline(
            "track pipeline",
            "line",
            wgpu::PrimitiveTopology::LineStrip,
            wgpu::VertexStepMode::Vertex,
        );
        Self {
            device: device.clone(),
            depth: None,
            cameras: scene
                .track
                .iter()
                .map(|v| Vec3::from_array(v.position))
                .collect(),
            selected: None,
            connected: true,
            follow: false,
            marker: pipeline(
                "selection",
                "marker",
                wgpu::PrimitiveTopology::TriangleStrip,
                wgpu::VertexStepMode::Instance,
            ),
            point_buffer,
            point_count: scene.points.len() as u32,
            track_buffer,
            track_count: scene.track.len() as u32,
            camera_buffer,
            camera_bind_group,
            point_pipeline,
            pose_pipeline: pipeline(
                "camera positions",
                "pose",
                wgpu::PrimitiveTopology::TriangleStrip,
                wgpu::VertexStepMode::Instance,
            ),
            point_size: 4.,
            circle: false,
            track_pipeline,
            center: scene.center,
            vertical_fov: None,
            radius: scene.radius,
        }
    }

    pub(crate) fn orbit_offset(&self, yaw: f32, pitch: f32, zoom: f32) -> Vec3 {
        Vec3::new(
            yaw.sin() * pitch.cos(),
            -yaw.cos() * pitch.cos(),
            pitch.sin(),
        ) * (self.radius * 3.0 * zoom)
    }

    /// Yaw and pitch are radians; zoom is a positive distance multiplier.
    pub fn draw(
        &mut self,
        queue: &wgpu::Queue,
        encoder: &mut wgpu::CommandEncoder,
        target: &wgpu::TextureView,
        width: u32,
        height: u32,
        yaw: f32,
        pitch: f32,
        zoom: f32,
        show_track: bool,
    ) {
        if width == 0 || height == 0 {
            return;
        }
        let yaw = if yaw.is_finite() { yaw } else { 0.0 };
        let pitch = if pitch.is_finite() {
            pitch.clamp(-1.5, 1.5)
        } else {
            0.0
        };
        let zoom = if zoom.is_finite() {
            zoom.clamp(0.1, 100.0)
        } else {
            1.0
        };
        let offset = self.orbit_offset(yaw, pitch, zoom);
        let eye = self
            .selected
            .filter(|_| self.follow)
            .map(|i| self.cameras[i]);
        let view = if let Some(position) = eye {
            Mat4::look_to_rh(position, -offset.normalize(), Vec3::Z)
        } else {
            Mat4::look_at_rh(self.center + offset, self.center, Vec3::Z)
        };
        let fov = self.vertical_fov.unwrap_or(if eye.is_some() {
            (55.0 * zoom).clamp(20., 110.)
        } else {
            50.
        });
        let projection = Mat4::perspective_rh(
            fov.to_radians(),
            width as f32 / height as f32,
            (self.radius * 0.001).max(0.0001),
            self.radius * 500.0,
        );
        let uniform = CameraUniform {
            matrix: (projection * view).to_cols_array_2d(),
            viewport: [width as f32, height as f32],
            point_size: self.point_size,
            circle: u32::from(self.circle),
        };
        queue.write_buffer(&self.camera_buffer, 0, bytemuck::bytes_of(&uniform));
        if !matches!(&self.depth, Some((w,h,_)) if (*w,*h)==(width,height)) {
            let texture = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("scene depth"),
                size: wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Depth24Plus,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            });
            self.depth = Some((width, height, texture.create_view(&Default::default())));
        }
        let depth = &self.depth.as_ref().unwrap().2;
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("scene pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: target,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color {
                        r: 0.025,
                        g: 0.04,
                        b: 0.06,
                        a: 1.0,
                    }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: depth,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.0),
                    store: wgpu::StoreOp::Discard,
                }),
                stencil_ops: None,
            }),
            multiview_mask: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_bind_group(0, &self.camera_bind_group, &[]);
        pass.set_pipeline(&self.point_pipeline);
        pass.set_vertex_buffer(0, self.point_buffer.slice(..));
        pass.draw(0..4, 0..self.point_count);
        if show_track && self.track_count > 0 {
            pass.set_vertex_buffer(0, self.track_buffer.slice(..));
            pass.set_pipeline(&self.pose_pipeline);
            pass.draw(0..4, 0..self.track_count);
            if let Some(index) = self.selected {
                let id = index as u32;
                pass.set_pipeline(&self.marker);
                pass.draw(0..4, id..id + 1);
            }
        }
        if show_track && self.connected && self.track_count > 1 {
            pass.set_pipeline(&self.track_pipeline);
            pass.set_vertex_buffer(0, self.track_buffer.slice(..));
            pass.draw(0..self.track_count, 0..1);
        }
    }
}
