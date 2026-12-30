use bytemuck::{Pod, Zeroable};
use glam::Vec3;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub(crate) struct Vertex {
    pub position: [f32; 3],
    pub color: [u8; 4],
}

/// Point cloud and camera trajectory, in the same coordinate space.
pub struct Scene {
    names: Vec<Option<String>>,
    pub(crate) points: Vec<Vertex>,
    pub(crate) track: Vec<Vertex>,
    pub(crate) center: Vec3,
    pub(crate) radius: f32,
}

impl Scene {
    pub fn camera_count(&self) -> usize {
        self.track.len()
    }
    pub fn camera_name(&self, index: usize) -> Option<&str> {
        self.names.get(index)?.as_deref()
    }
    /// Parse an ASCII PLY vertex cloud and a JSON object containing `positions`.
    pub fn parse(ply: &[u8], poses: &[u8]) -> Result<Self, String> {
        let ply = std::str::from_utf8(ply).map_err(|e| format!("PLY is not UTF-8: {e}"))?;
        let mut lines = ply.lines();
        if lines.next().map(str::trim) != Some("ply") {
            return Err("Missing PLY signature".into());
        }
        let mut ascii = false;
        let mut in_vertex = false;
        let mut vertex_count = None;
        let mut properties = Vec::new();
        let mut ended = false;
        for line in lines.by_ref() {
            let parts: Vec<_> = line.split_whitespace().collect();
            match parts.as_slice() {
                ["format", "ascii", "1.0"] => ascii = true,
                ["format", ..] => return Err("Only ASCII PLY 1.0 is supported".into()),
                ["element", name, count] => {
                    in_vertex = *name == "vertex";
                    if in_vertex {
                        vertex_count = Some(
                            count
                                .parse::<usize>()
                                .map_err(|_| "Invalid PLY vertex count")?,
                        );
                    }
                }
                ["property", kind, name] if in_vertex && *kind != "list" => {
                    properties.push((*name).to_string())
                }
                ["property", "list", ..] if in_vertex => {
                    return Err("PLY vertex lists are unsupported".into());
                }
                ["end_header"] => {
                    ended = true;
                    break;
                }
                _ => {}
            }
        }
        if !ascii || !ended {
            return Err("Incomplete ASCII PLY header".into());
        }
        let count = vertex_count.ok_or("Missing PLY vertex element")?;
        let find = |name: &str| properties.iter().position(|p| p == name);
        let x = find("x").ok_or("Missing PLY x property")?;
        let y = find("y").ok_or("Missing PLY y property")?;
        let z = find("z").ok_or("Missing PLY z property")?;
        let colors = [find("red"), find("green"), find("blue")];
        let mut points = Vec::with_capacity(count);
        for (i, line) in lines.by_ref().take(count).enumerate() {
            let mut position = [0.0; 3];
            let mut color = [191, 209, 217, 255];
            let mut seen = 0;
            for (index, token) in line.split_whitespace().enumerate().take(properties.len()) {
                seen += 1;
                let coordinate = if index == x {
                    Some(0)
                } else if index == y {
                    Some(1)
                } else if index == z {
                    Some(2)
                } else {
                    None
                };
                let channel = colors.iter().position(|c| *c == Some(index));
                if coordinate.is_none() && channel.is_none() {
                    continue;
                }
                let value: f32 = token
                    .parse()
                    .map_err(|_| format!("Invalid PLY vertex {i}"))?;
                if !value.is_finite() {
                    return Err(format!("Non-finite PLY vertex {i}"));
                }
                if let Some(axis) = coordinate {
                    position[axis] = value;
                }
                if let Some(channel) = channel {
                    color[channel] = value.clamp(0.0, 255.0).round() as u8;
                }
            }
            if seen < properties.len() {
                return Err(format!("Incomplete PLY vertex {i}"));
            }
            points.push(Vertex { position, color });
        }
        if points.len() != count {
            return Err("PLY has fewer vertices than declared".into());
        }
        let json: serde_json::Value =
            serde_json::from_slice(poses).map_err(|e| format!("Invalid pose JSON: {e}"))?;
        let positions = json
            .get("positions")
            .and_then(|p| p.as_array())
            .ok_or("Pose JSON must contain a positions array")?;
        let mut track = Vec::with_capacity(positions.len());
        for (i, position) in positions.iter().enumerate() {
            let values = position
                .as_array()
                .filter(|v| v.len() >= 3)
                .ok_or_else(|| format!("Invalid pose {i}"))?;
            let mut xyz = [0.0; 3];
            for channel in 0..3 {
                let value = values[channel]
                    .as_f64()
                    .ok_or_else(|| format!("Invalid pose {i}"))? as f32;
                if !value.is_finite() {
                    return Err(format!("Non-finite pose {i}"));
                }
                xyz[channel] = value;
            }
            track.push(Vertex {
                position: xyz,
                color: [194, 166, 255, 255],
            });
        }
        // Sample each source separately so a dense cloud cannot drown out the track.
        // Per-axis 1st–99th percentiles remove isolated reconstruction outliers.
        let mut min = Vec3::splat(f32::INFINITY);
        let mut max = Vec3::splat(f32::NEG_INFINITY);
        for source in [&points[..], &track[..]] {
            if let Some((low, high)) = robust_bounds(source) {
                min = min.min(low);
                max = max.max(high);
            }
        }
        let (center, radius) = if min.is_finite() && max.is_finite() {
            ((min + max) * 0.5, ((max - min).length() * 0.5).max(0.01))
        } else {
            (Vec3::ZERO, 1.0)
        };
        let names = positions
            .iter()
            .enumerate()
            .map(|(i, _)| {
                let camera = &json["cameraPoses"][i];
                camera["name"]
                    .as_str()
                    .or_else(|| camera["id"].as_str())
                    .map(str::to_owned)
                    .or_else(|| {
                        camera["timeSeconds"]
                            .as_f64()
                            .map(|time| format!("{time:.2} s"))
                    })
            })
            .collect();
        Ok(Self {
            names,
            points,
            track,
            center,
            radius,
        })
    }
}

// A bounded sample caps temporary memory and selection cost on large scenes.
fn robust_bounds(vertices: &[Vertex]) -> Option<(Vec3, Vec3)> {
    if vertices.is_empty() {
        return None;
    }
    const MAX_SAMPLES: usize = 65_536;
    let stride = vertices.len().div_ceil(MAX_SAMPLES);
    let mut axes: [Vec<f32>; 3] =
        std::array::from_fn(|_| Vec::with_capacity(vertices.len().div_ceil(stride)));
    for vertex in vertices.iter().step_by(stride) {
        for (axis, values) in axes.iter_mut().enumerate() {
            values.push(vertex.position[axis]);
        }
    }
    let n = axes[0].len();
    let trim = if n >= 100 { n / 100 } else { 0 };
    let mut lower = [0.0; 3];
    let mut upper = [0.0; 3];
    for (axis, values) in axes.iter_mut().enumerate() {
        values.select_nth_unstable_by(trim, f32::total_cmp);
        lower[axis] = values[trim];
        values.select_nth_unstable_by(n - 1 - trim, f32::total_cmp);
        upper[axis] = values[n - 1 - trim];
    }
    Some((Vec3::from_array(lower), Vec3::from_array(upper)))
}

#[cfg(test)]
mod tests {
    use super::*;
    const PLY: &[u8] = b"ply\nformat ascii 1.0\nelement vertex 2\nproperty uchar blue\nproperty float z\nproperty float x\nproperty uchar red\nproperty float y\nproperty uchar green\nend_header\n30 3 1 10 2 20\n60 6 4 40 5 50\n";
    #[test]
    fn parses_reordered_fields_and_packed_colors() {
        let scene = Scene::parse(PLY, br#"{"positions":[[1,2,3],[4,5,6]]}"#).unwrap();
        assert_eq!(std::mem::size_of::<Vertex>(), 16);
        assert_eq!(scene.points[0].position, [1.0, 2.0, 3.0]);
        assert_eq!(scene.points[0].color, [10, 20, 30, 255]);
        assert_eq!(scene.track.len(), 2);
    }
    #[test]
    fn frames_each_source_and_excludes_isolated_outliers() {
        let mut points = vec![
            Vertex {
                position: [0.0, 0.0, 0.0],
                color: [0; 4]
            };
            101
        ];
        points[100].position = [1_000_000.0, 0.0, 0.0];
        let (min, max) = robust_bounds(&points).unwrap();
        assert_eq!(min, Vec3::ZERO);
        assert_eq!(max, Vec3::ZERO);
        let mut ply = String::from(
            "ply\nformat ascii 1.0\nelement vertex 101\nproperty float x\nproperty float y\nproperty float z\nend_header\n",
        );
        for point in points {
            ply.push_str(&format!(
                "{} {} {}\n",
                point.position[0], point.position[1], point.position[2]
            ));
        }
        let scene = Scene::parse(ply.as_bytes(), br#"{"positions":[[10,0,0],[12,0,0]]}"#).unwrap();
        assert!((scene.center.x - 6.0).abs() < 0.01);
        assert!(scene.radius < 10.0);
    }
    #[test]
    fn rejects_malformed_and_nonfinite_inputs() {
        assert!(
            Scene::parse(b"ply\nformat binary_little_endian 1.0\nend_header\n", b"{}").is_err()
        );
        assert!(Scene::parse(PLY, br#"{"positions":[[1,2,"bad"]]}"#).is_err());
        assert!(Scene::parse(b"ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\nNaN 0 0\n", br#"{"positions":[]}"#).is_err());
    }
}
