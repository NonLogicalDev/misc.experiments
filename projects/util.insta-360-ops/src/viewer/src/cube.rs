//! Orthographic navigation cube. The rendered frame and its basis travel together,
//! so the control also tracks a decoder that is catching up after a seek.
use crate::{Viewer, lens::Lens};
use gpui::{
    Context, FontWeight, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, PathBuilder,
    Pixels, Point, Window, canvas, div, point, prelude::*, px, rgb, rgba,
};
use insta360_core::motion::{Orientation, Stabilization};
use std::{
    array::from_fn,
    f32::consts::{PI, TAU},
};

type Vector = [f64; 3];
pub type Matrix = [Vector; 3];
pub const IDENTITY: Matrix = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];

fn dot(a: Vector, b: Vector) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn transpose(m: Matrix) -> Matrix {
    from_fn(|i| m.map(|v| v[i]))
}
fn mul(a: Matrix, b: Matrix) -> Matrix {
    let cols = transpose(b);
    a.map(|row| cols.map(|col| dot(row, col)))
}

#[derive(Clone, Copy)]
pub struct Basis {
    // World -> panorama (before user navigation) and world -> screen (Y up, Z toward viewer).
    panorama: Matrix,
    screen: Matrix,
    roll: f32,
}

impl Basis {
    pub fn new(lens: Lens, mode: impl Into<Stabilization>, pose: Matrix) -> Self {
        // Sampling uses camera = correction * panorama. Invert just that
        // correction to recover the orientation still visible in this frame.
        let mode = mode.into();
        let panorama = if mode == Orientation::Full.into() {
            IDENTITY
        } else {
            mul(transpose(mode.apply(pose)), pose)
        };
        let (sy, cy) = f64::from(lens.yaw).sin_cos();
        let (sp, cp) = f64::from(lens.pitch).sin_cos();
        let (sr, cr) = f64::from(lens.roll).sin_cos();
        let view = [
            [cy, 0., sy],
            [-sy * sp, cp, cy * sp],
            [-sy * cp, -sp, cy * cp],
        ];
        let roll = [[cr, sr, 0.], [-sr, cr, 0.], [0., 0., 1.]];
        Self {
            panorama,
            screen: mul(roll, mul(view, panorama)),
            roll: lens.roll,
        }
    }

    fn project(self, p: Vector) -> [f32; 2] {
        [
            dot(self.screen[0], p) as f32 * HALF,
            -dot(self.screen[1], p) as f32 * HALF,
        ]
    }

    // Intersect the orthographic ray with the nearest cube face. Reserve
    // the outer fifth of each face for edge and corner views.
    fn target(self, [x, y]: [f32; 2]) -> Option<Vector> {
        let [r, u, n] = self.screen;
        let p: Vector = from_fn(|i| (f64::from(x) * r[i] - f64::from(y) * u[i]) / f64::from(HALF));
        let mut near = f64::INFINITY;
        for i in 0..3 {
            if n[i].abs() > 1e-7 {
                near = near.min((n[i].signum() - p[i]) / n[i]);
            }
        }
        let hit: Vector = from_fn(|i| p[i] + n[i] * near);
        if hit.iter().any(|v| v.abs() > 1.00001) {
            return None;
        }
        Some(hit.map(|v| if v.abs() > 0.62 { v.signum() } else { 0. }))
    }

    fn aim(self, normal: Vector, lens: &mut Lens) {
        // The near face points back at us. Look along its opposite ray.
        let [x, y, z] = self.panorama.map(|row| -dot(row, normal));
        let h = x.hypot(z);
        let yaw = if h < 1e-6 {
            lens.yaw
        } else {
            x.atan2(-z) as f32
        };
        lens.rotate(yaw - lens.yaw, y.atan2(h) as f32 - lens.pitch);
    }
}

const SIZE: f32 = 104.;
const HALF: f32 = 21.;
const RING: f32 = 44.;
const MARGIN: f32 = 10.;
const INK: u32 = 0x12161c;
const PAPER: u32 = 0xfffcf2;

// Negative and positive normals on each axis. The names describe the view
// reached by clicking a face, relative to the clip's initial heading.
const SIDES: [[(&str, &str, u32); 2]; 3] = [
    [("R", "Right", 0xff7253), ("L", "Left", 0x70d9bd)],
    [("U", "Up", 0xffcf4a), ("D", "Down", 0xd398ee)],
    [("B", "Back", 0xf59bb2), ("F", "Front", 0x78b6ff)],
];

fn label(target: Vector) -> String {
    (0..3)
        .rev()
        .filter(|&i| target[i] != 0.)
        .map(|i| SIDES[i][usize::from(target[i] > 0.)].1)
        .collect::<Vec<_>>()
        .join(" · ")
}

fn offset(p: Point<Pixels>, origin: Point<Pixels>) -> [f32; 2] {
    [f32::from(p.x - origin.x), f32::from(p.y - origin.y)]
}

fn angle([x, y]: [f32; 2]) -> f32 {
    x.atan2(-y)
}
fn wrap(value: f32) -> f32 {
    (value + PI).rem_euclid(TAU) - PI
}

#[derive(Clone, Copy)]
enum Action {
    Orbit(Option<Vector>),
    Roll,
}

fn action(basis: Basis, pos: [f32; 2]) -> Action {
    if (RING - 7. ..=SIZE / 2.).contains(&pos[0].hypot(pos[1])) {
        Action::Roll
    } else {
        Action::Orbit(basis.target(pos))
    }
}

#[derive(Clone, Copy)]
pub struct Drag {
    center: Point<Pixels>,
    start: [f32; 2],
    last: [f32; 2],
    action: Action,
    moved: bool,
}

impl Drag {
    fn update(&mut self, lens: &mut Lens, pos: [f32; 2], shift: bool) {
        if !self.moved && (pos[0] - self.start[0]).hypot(pos[1] - self.start[1]) < 3. {
            return;
        }
        self.moved = true;
        let dx = pos[0] - self.last[0];
        let dy = pos[1] - self.last[1];
        match self.action {
            Action::Roll => {
                if pos[0].hypot(pos[1]) < 8. {
                    return;
                }
                lens.roll = wrap(lens.roll + wrap(angle(pos) - angle(self.last)));
            }
            Action::Orbit(_) if shift => lens.rotate(dx * PI / 180., 0.),
            Action::Orbit(_) => lens.turn_screen(dx * PI / 180., -dy * PI / 180.),
        }
        self.last = pos;
    }
}

fn polygon(window: &mut Window, points: &[Point<Pixels>], color: u32, stroke: Option<f32>) {
    let mut path = match stroke {
        Some(width) => PathBuilder::stroke(px(width)),
        None => PathBuilder::fill(),
    };
    path.move_to(points[0]);
    for &p in &points[1..] {
        path.line_to(p);
    }
    path.close();
    if let Ok(path) = path.build() {
        window.paint_path(path, rgb(color));
    }
}

fn paint(window: &mut Window, center: Point<Pixels>, basis: Basis, target: Option<Vector>) {
    let to_screen = |v| {
        let [x, y] = basis.project(v);
        center + point(px(x), px(y))
    };
    for i in 0..3 {
        let z = basis.screen[2][i];
        if z.abs() < 1e-5 {
            continue;
        }
        let sign = z.signum();
        let j = (i + 1) % 3;
        let k = (i + 2) % 3;
        let quad = |u: [f64; 2], v: [f64; 2]| {
            [(0, 0), (1, 0), (1, 1), (0, 1)].map(|(a, b)| {
                let mut p = [0.; 3];
                p[i] = sign;
                p[j] = u[a];
                p[k] = v[b];
                to_screen(p)
            })
        };
        let face = quad([-1., 1.], [-1., 1.]);
        polygon(window, &face, SIDES[i][usize::from(z > 0.)].2, None);
        if let Some(hit) = target
            && hit[i] == sign
        {
            let range = |v: f64| {
                if v == 0. {
                    [-0.62, 0.62]
                } else {
                    [v * 0.62, v]
                }
            };
            polygon(window, &quad(range(hit[j]), range(hit[k])), PAPER, None);
        }
        polygon(window, &face, INK, Some(1.35));
        // A small index on each face shows roll even at a head-on view.
        // On the polar faces it points toward the starting meridian.
        if z.abs() > 0.25 {
            let tick = match i {
                0 | 1 => quad([0.70, 0.80], [-0.23, 0.23]),
                _ => quad([-0.23, 0.23], [0.70, 0.80]),
            };
            polygon(window, &tick, INK, None);
        }
    }
}

impl Viewer {
    pub fn cube_overlay(
        &self,
        basis: Basis,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let center = point(
            px(self.canvas.left + self.canvas.w - MARGIN - SIZE / 2.),
            px(self.canvas.top + MARGIN + SIZE / 2.),
        );
        let mouse = offset(window.mouse_position(), center);
        let hovering = mouse[0].hypot(mouse[1]) <= SIZE / 2. && self.panel.is_none();
        let active = self
            .cube_drag
            .map(|d| d.action)
            .or_else(|| hovering.then(|| action(basis, mouse)));
        let target = match active {
            Some(Action::Orbit(t)) if self.cube_drag.is_none() => t,
            _ => None,
        };
        let rolling = matches!(active, Some(Action::Roll));
        let caption = match active {
            Some(Action::Roll) => Some(format!("Roll {:+.0}°", self.view.lens.roll.to_degrees())),
            Some(Action::Orbit(_)) if self.cube_drag.is_some() => Some(format!(
                "{:+.0}°  {:+.0}°",
                self.view.lens.yaw.to_degrees(),
                self.view.lens.pitch.to_degrees()
            )),
            Some(Action::Orbit(_)) => Some(target.map(label).unwrap_or_else(|| "Orbit".into())),
            _ => None,
        };
        let (s, c) = basis.roll.sin_cos();
        let view = cx.weak_entity();
        div()
            .id("reference-cube")
            .absolute()
            .right(px(MARGIN))
            .top(px(MARGIN))
            .size(px(SIZE))
            .cursor_pointer()
            .on_hover(cx.listener(|_, _, _, cx| cx.notify()))
            .on_mouse_move(cx.listener(|_, _: &MouseMoveEvent, _, cx| cx.notify()))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, e: &MouseDownEvent, _, cx| {
                    if this.panel.is_some() {
                        return;
                    }
                    this.finish_transition();
                    let start = offset(e.position, center);
                    let action = action(basis, start);
                    this.last_point = None;
                    if matches!(action, Action::Roll) && e.click_count == 2 {
                        this.view.lens.roll = 0.;
                        this.project();
                    } else {
                        this.cube_drag = Some(Drag {
                            center,
                            start,
                            last: start,
                            action,
                            moved: false,
                        });
                    }
                    cx.stop_propagation();
                    cx.notify();
                }),
            )
            .child(
                div()
                    .absolute()
                    .left(px(SIZE / 2. - RING))
                    .top(px(SIZE / 2. - RING))
                    .size(px(RING * 2.))
                    .rounded_full()
                    .bg(rgba(if active.is_some() {
                        0x17191ee8
                    } else {
                        0x10131992
                    }))
                    .border_1()
                    .border_color(rgba(if rolling { 0xff714bff } else { 0xffffff98 })),
            )
            .child(
                canvas(
                    |_, _, _| (),
                    move |bounds, _, window, _| {
                        paint(window, bounds.center(), basis, target);
                        // Keep tracking even when the pointer leaves the control.
                        let update = view.clone();
                        window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                            if !phase.capture() {
                                return;
                            }
                            let Some(view) = update.upgrade() else { return };
                            if view.read(cx).cube_drag.is_none() {
                                return;
                            }
                            cx.stop_propagation();
                            view.update(cx, |this, cx| {
                                if !e.dragging() {
                                    this.cube_drag = None;
                                } else if let Some(drag) = this.cube_drag.as_mut() {
                                    drag.update(
                                        &mut this.view.lens,
                                        offset(e.position, drag.center),
                                        e.modifiers.shift,
                                    );
                                    this.project();
                                }
                                cx.notify();
                            });
                        });
                        window.on_mouse_event(move |e: &MouseUpEvent, phase, _, cx| {
                            if !phase.capture() || e.button != MouseButton::Left {
                                return;
                            }
                            let Some(view) = view.upgrade() else { return };
                            if view.read(cx).cube_drag.is_none() {
                                return;
                            }
                            cx.stop_propagation();
                            view.update(cx, |this, cx| {
                                if let Some(mut drag) = this.cube_drag.take() {
                                    drag.update(
                                        &mut this.view.lens,
                                        offset(e.position, drag.center),
                                        e.modifiers.shift,
                                    );
                                    if !drag.moved
                                        && let Action::Orbit(Some(normal)) = drag.action
                                    {
                                        basis.aim(normal, &mut this.view.lens);
                                    }
                                    this.project();
                                }
                                cx.notify();
                            });
                        });
                    },
                )
                .size_full(),
            )
            .children((0..3).filter_map(move |i| {
                let z = basis.screen[2][i];
                if z.abs() < 0.46 {
                    return None;
                }
                let (letter, _, _) = SIDES[i][usize::from(z > 0.)];
                let [x, y] = basis.project(IDENTITY[i].map(|v| v * z.signum()));
                let size = (z.abs() as f32 * 15.).max(10.);
                Some(
                    div()
                        .absolute()
                        .size(px(20.))
                        .left(px(SIZE / 2. + x - 10.))
                        .top(px(SIZE / 2. + y - 10.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_color(rgb(INK))
                        .text_size(px(size))
                        .font_weight(FontWeight::BOLD)
                        .child(letter),
                )
            }))
            .child(
                div()
                    .absolute()
                    .left(px(SIZE / 2. + RING * s - 4.5))
                    .top(px(SIZE / 2. - RING * c - 4.5))
                    .size(px(9.))
                    .rounded_full()
                    .bg(rgb(0xff603b))
                    .border_1()
                    .border_color(rgb(PAPER)),
            )
            .when_some(caption, |el, caption| {
                el.child(
                    div()
                        .absolute()
                        .top(px(SIZE))
                        .right(px(0.))
                        .w(px(SIZE))
                        .flex()
                        .justify_center()
                        .child(
                            div()
                                .rounded_md()
                                .px(px(7.))
                                .py(px(3.))
                                .bg(rgba(0x101319e8))
                                .text_size(px(11.))
                                .text_color(rgb(PAPER))
                                .child(caption),
                        ),
                )
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lens::Warp;
    const TURN: Matrix = [[0., 0., 1.], [0., 1., 0.], [-1., 0., 0.]];
    const TILT: Matrix = [[1., 0., 0.], [0., 0., -1.], [0., 1., 0.]];

    #[test]
    fn world_up_and_heading_follow_the_selected_correction() {
        let pose = mul(TILT, TURN);
        for warp in [
            Warp::Linear,
            Warp::Dewarp,
            Warp::MegaView,
            Warp::UltraWide,
            Warp::TinyPlanet,
            Warp::CrystalBall,
        ] {
            let mut lens = Lens::default();
            lens.set_warp(warp);
            lens.rotate(0.75, 0.31);
            lens.roll = 0.54;
            let view = Basis::new(lens, Orientation::Full, IDENTITY).screen;
            for (mode, residual) in [
                (Orientation::Stitched, pose),
                (Orientation::Horizon, TURN),
                (Orientation::Full, IDENTITY),
            ] {
                let expected = mul(view, residual);
                let actual = Basis::new(lens, mode, pose).screen;
                for (x, y) in actual
                    .into_iter()
                    .flatten()
                    .zip(expected.into_iter().flatten())
                {
                    assert!((x - y).abs() < 1e-6);
                }
            }
        }
    }

    #[test]
    fn all_26_world_targets_center_and_pick_back_after_roll() {
        let mut lens = Lens {
            roll: -0.62,
            ..Lens::default()
        };
        for mode in [
            Orientation::Stitched,
            Orientation::Full,
            Orientation::Horizon,
        ] {
            let pose = mul(TILT, TURN);
            for code in 1..27 {
                let target = from_fn(|i| [0., 1., -1.][(code / 3usize.pow(i as u32)) % 3]);
                let before = Basis::new(lens, mode, pose);
                before.aim(target, &mut lens);
                let after = Basis::new(lens, mode, pose);
                let p = after.project(target);
                assert!(p[0].hypot(p[1]) < 0.001);
                assert_eq!(after.target([0., 0.]), Some(target));
                assert_eq!(lens.roll, -0.62);
                assert_eq!(lens.fov, Lens::default().fov);
            }
        }
    }

    #[test]
    fn roll_crosses_wrap_and_shift_drag_isolates_heading() {
        let mut lens = Lens::default();
        let mut drag = Drag {
            center: point(px(0.), px(0.)),
            start: [4., 44.],
            last: [4., 44.],
            action: Action::Roll,
            moved: false,
        };
        drag.update(&mut lens, [-4., 44.], false);
        assert!(lens.roll > 0.17 && lens.roll < 0.19);
        assert_eq!((lens.pitch, lens.yaw), (0., 0.));
        drag.action = Action::Orbit(None);
        drag.update(&mut lens, [86., 0.], true);
        assert!((lens.yaw - PI / 2.).abs() < 1e-5);
        assert_eq!(lens.pitch, 0.);
    }
}
