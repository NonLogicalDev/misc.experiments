use super::decode::{IDENTITY, Layout, Picture, Pixels};
use crate::lens::Lens;
use anyhow::{Result, ensure};
use eframe::{
    egui, egui_glow,
    glow::{self as gl, HasContext},
};
use insta360_core::{color::Adjustments, motion::Orientation};
use std::{sync::Arc, time::Instant};

const VERTEX: &str = r#"#version 330 core
out vec2 pos;
void main() {
    pos=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;
    gl_Position=vec4(pos,0.,1.);
}"#;

#[derive(Default, Clone, Copy)]
pub struct View {
    pub lens: Lens,
    pub overview: bool,
    pub raw: bool,
    pub stabilization: Orientation,
    pub adjustments: Adjustments,
}

#[derive(Clone, Copy)]
struct Pipeline {
    program: gl::Program,
    vao: gl::VertexArray,
    textures: [gl::Texture; 6],
    color: [[f32; 6]; 2],
}

pub struct Renderer {
    gl: Arc<gl::Context>,
    pipeline: Pipeline,
    pub picture: Option<Picture>,
    pub path: &'static str,
    retired: Vec<(gl::Fence, Picture)>,
}

impl Renderer {
    pub fn new(gl: Arc<gl::Context>) -> Result<Self> {
        // All GL calls here and in upload run with eframe's context current.
        unsafe {
            eprintln!("OpenGL · {}", gl.get_parameter_string(gl::RENDERER));
            let program = gl.create_program().map_err(anyhow::Error::msg)?;
            for (kind, source) in [
                (gl::VERTEX_SHADER, VERTEX),
                (gl::FRAGMENT_SHADER, include_str!("projection.glsl")),
            ] {
                let shader = gl.create_shader(kind).map_err(anyhow::Error::msg)?;
                gl.shader_source(shader, source);
                gl.compile_shader(shader);
                ensure!(
                    gl.get_shader_compile_status(shader),
                    "{}",
                    gl.get_shader_info_log(shader)
                );
                gl.attach_shader(program, shader);
                gl.delete_shader(shader);
            }
            gl.link_program(program);
            ensure!(
                gl.get_program_link_status(program),
                "{}",
                gl.get_program_info_log(program)
            );
            gl.use_program(Some(program));
            let mut textures = Vec::new();
            for (i, name) in ["frontY", "frontUV", "frontV", "backY", "backUV", "backV"]
                .iter()
                .enumerate()
            {
                gl.uniform_1_i32(gl.get_uniform_location(program, name).as_ref(), i as i32);
                let texture = gl.create_texture().map_err(anyhow::Error::msg)?;
                textures.push(texture);
                gl.bind_texture(gl::TEXTURE_2D, Some(texture));
                for p in [gl::TEXTURE_MIN_FILTER, gl::TEXTURE_MAG_FILTER] {
                    gl.tex_parameter_i32(gl::TEXTURE_2D, p, gl::LINEAR as i32);
                }
                gl.tex_parameter_i32(gl::TEXTURE_2D, gl::TEXTURE_WRAP_T, gl::CLAMP_TO_EDGE as i32);
            }
            let vao = gl.create_vertex_array().map_err(anyhow::Error::msg)?;
            let pipeline = Pipeline {
                program,
                vao,
                textures: textures.try_into().unwrap(),
                color: [[0.; 6]; 2],
            };
            Ok(Self {
                gl,
                pipeline,
                picture: None,
                path: "",
                retired: Vec::new(),
            })
        }
    }

    pub fn clear(&mut self) {
        // An imported surface must not return to VA-API until the GPU has
        // finished reading it, including the last redraw while paused.
        unsafe {
            let gl = &self.gl;
            if let Some(picture) = self.picture.take() {
                match gl.fence_sync(gl::SYNC_GPU_COMMANDS_COMPLETE, 0) {
                    Ok(fence) => self.retired.push((fence, picture)),
                    Err(_) => gl.finish(),
                }
            }
            if self.retired.len() > 3 {
                gl.finish();
            }
            self.retired.retain(|(fence, _)| {
                if gl.client_wait_sync(*fence, gl::SYNC_FLUSH_COMMANDS_BIT, 0)
                    == gl::TIMEOUT_EXPIRED
                {
                    return true;
                }
                gl.delete_sync(*fence);
                false
            });
        }
    }

    pub fn upload(&mut self, picture: Picture) -> Result<()> {
        self.clear();
        let p = &mut self.pipeline;
        let gl = &self.gl;
        let [w, h] = picture.size;
        p.color = [[0.; 6]; 2];
        unsafe {
            ensure!(
                w.max(h) <= gl.get_parameter_i32(gl::MAX_TEXTURE_SIZE),
                "Frame exceeds OpenGL texture limit"
            );
            gl.active_texture(gl::TEXTURE0);
            for texture in p.textures {
                gl.bind_texture(gl::TEXTURE_2D, Some(texture));
                let wrap = if picture.layout == Layout::Sphere {
                    gl::REPEAT
                } else {
                    gl::CLAMP_TO_EDGE
                };
                gl.tex_parameter_i32(gl::TEXTURE_2D, gl::TEXTURE_WRAP_S, wrap as i32);
            }
            self.path = match &picture.pixels {
                Pixels::Poster(bytes) => {
                    let (y, uv) = bytes[40..].split_at((w * h) as usize);
                    gl.pixel_store_i32(gl::UNPACK_ALIGNMENT, 1);
                    for (i, format, internal, plane) in
                        [(0, gl::RED, gl::R8, y), (1, gl::RG, gl::RG8, uv)]
                    {
                        gl.bind_texture(gl::TEXTURE_2D, Some(p.textures[i]));
                        gl.tex_image_2d(
                            gl::TEXTURE_2D,
                            0,
                            internal as i32,
                            w >> i,
                            h >> i,
                            0,
                            format,
                            gl::UNSIGNED_BYTE,
                            gl::PixelUnpackData::Slice(Some(plane)),
                        );
                    }
                    gl.pixel_store_i32(gl::UNPACK_ALIGNMENT, 4);
                    p.color[0] = [0., 1., 1., 128. / 255., 601., 0.];
                    "Embedded preview"
                }
                Pixels::Original(front, rear) => {
                    let [a, b, u, c, d, v] = p.textures.map(|t| t.0.get());
                    let path = front.upload([a, b, u], &mut p.color[0])?;
                    if let Some(rear) = rear
                        && rear.upload([c, d, v], &mut p.color[1])? != path
                    {
                        "Mixed upload"
                    } else {
                        path
                    }
                }
            };
        }
        self.picture = Some(picture);
        Ok(())
    }

    pub fn paint(
        &self,
        ui: &egui::Ui,
        rect: egui::Rect,
        view: View,
        measure: Option<Instant>,
        capture: Option<std::path::PathBuf>,
    ) {
        let Some(pic) = &self.picture else { return };
        let p = self.pipeline;
        let layout = pic.layout;
        let mode = if view.raw && layout.camera() {
            2
        } else {
            i32::from(view.overview)
        };
        let turns = pic.rotation;
        let params = pic.camera.as_ref().map_or([0.; 23], |c| c.params);
        let pose = pic
            .camera
            .as_ref()
            .map_or(IDENTITY, |c| view.stabilization.apply(c.pose(pic.pts)));
        let pose = pose.map(|row| row.map(|x| x as f32));
        let label = self.path;
        ui.painter().add(egui::PaintCallback {
            rect,
            callback: Arc::new(egui_glow::CallbackFn::new(move |info, painter| unsafe {
                let gl = painter.gl();
                let vp = info.viewport_in_pixels();
                let lens = view.lens;
                gl.use_program(Some(p.program));
                gl.bind_vertex_array(Some(p.vao));
                for (i, texture) in p.textures.iter().enumerate() {
                    gl.active_texture(gl::TEXTURE0 + i as u32);
                    gl.bind_texture(gl::TEXTURE_2D, Some(*texture));
                }
                gl.active_texture(gl::TEXTURE0);
                let loc = |name| gl.get_uniform_location(p.program, name);
                gl.uniform_2_f32(
                    loc("size").as_ref(),
                    vp.width_px as f32,
                    vp.height_px as f32,
                );
                gl.uniform_3_f32(loc("angles").as_ref(), lens.yaw, lens.pitch, lens.roll);
                gl.uniform_2_f32_slice(loc("scales").as_ref(), &lens.scales());
                gl.uniform_1_f32(loc("projection").as_ref(), lens.position());
                gl.uniform_1_i32(loc("layoutId").as_ref(), layout as i32);
                gl.uniform_1_i32(loc("mode").as_ref(), mode);
                gl.uniform_1_i32(loc("turns").as_ref(), turns);
                gl.uniform_1_f32_slice(loc("color").as_ref(), p.color.as_flattened());
                gl.uniform_1_f32_slice(loc("c").as_ref(), &params);
                gl.uniform_1_f32_slice(loc("adjust").as_ref(), &view.adjustments.coefficients());
                gl.uniform_matrix_3_f32_slice(loc("pose").as_ref(), true, pose.as_flattened());
                gl.draw_arrays(gl::TRIANGLES, 0, 3);
                if let Some(start) = measure {
                    gl.finish();
                    let mut center = [0; 4];
                    gl.read_pixels(
                        vp.left_px + vp.width_px / 2,
                        vp.from_bottom_px + vp.height_px / 2,
                        1,
                        1,
                        gl::RGBA,
                        gl::UNSIGNED_BYTE,
                        gl::PixelPackData::Slice(Some(&mut center)),
                    );
                    eprintln!(
                        "GPU draw · {label} · {:.2} ms · center {center:?} · GL error {}",
                        start.elapsed().as_secs_f64() * 1e3,
                        gl.get_error()
                    );
                }
                if let Some(path) = capture.clone() {
                    let (w, h) = (vp.width_px, vp.height_px);
                    let mut data = vec![0; (w * h * 4) as usize];
                    gl.read_pixels(
                        vp.left_px,
                        vp.from_bottom_px,
                        w,
                        h,
                        gl::RGBA,
                        gl::UNSIGNED_BYTE,
                        gl::PixelPackData::Slice(Some(&mut data)),
                    );
                    let mut img = image::RgbaImage::from_raw(w as u32, h as u32, data).unwrap();
                    image::imageops::flip_vertical_in_place(&mut img);
                    let save = || -> anyhow::Result<()> {
                        let file = std::fs::File::create_new(&path)?;
                        let mut out = std::io::BufWriter::new(file);
                        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 95)
                            .encode_image(&image::DynamicImage::ImageRgba8(img).into_rgb8())?;
                        std::io::Write::flush(&mut out)?;
                        Ok(())
                    };
                    if let Err(e) = save() {
                        eprintln!("Could not save {}: {e}", path.display())
                    }
                }
            })),
        });
    }
    pub fn destroy(&mut self) {
        unsafe {
            self.gl.finish();
            for (fence, _) in self.retired.drain(..) {
                self.gl.delete_sync(fence)
            }
            for tex in self.pipeline.textures {
                self.gl.delete_texture(tex)
            }
            self.gl.delete_vertex_array(self.pipeline.vao);
            self.gl.delete_program(self.pipeline.program);
        }
    }
}
