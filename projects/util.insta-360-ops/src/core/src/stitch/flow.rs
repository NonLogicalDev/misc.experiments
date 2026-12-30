//! Match local texture in the two fisheyes along their shared great circle.
//! Offsets are (azimuth in radians, camera Z) from the front lens into the rear.
use super::Frame;
use rayon::prelude::*;
use std::{array::from_fn, f32::consts::TAU};

const NODES: usize = 512;
const PATCH: [f32; 5] = [-0.012, -0.006, 0., 0.006, 0.012];
type Offset = [f32; 2];

pub(super) struct Field([Offset; NODES]);

impl Field {
    pub(super) fn estimate(frame: &Frame<'_>) -> Self {
        let mut raw = [[0.; 2]; NODES];
        raw.par_iter_mut().enumerate().for_each(|(i, offset)| {
            *offset = displacement(frame, i as f32 * TAU / NODES as f32);
        });
        // The last node and the first node meet on the same physical seam.
        Self(from_fn(|i| {
            let prev = raw[(i + NODES - 1) % NODES];
            let next = raw[(i + 1) % NODES];
            from_fn(|j| (prev[j] + 2. * raw[i][j] + next[j]) * 0.25)
        }))
    }

    pub(super) fn align(&self, d: [f32; 3], alpha: f32) -> [[f32; 3]; 2] {
        let [x, y, z] = d;
        let phi = y.atan2(x);
        let index = phi.rem_euclid(TAU) * (NODES as f32 / TAU);
        let i = index as usize;
        let a = self.0[i % NODES];
        let b = self.0[(i + 1) % NODES];
        let [dp, dz] = from_fn(|j| a[j] + index.fract() * (b[j] - a[j]));
        if dp == 0. && dz == 0. {
            return [d, d];
        }
        // At either edge the visible lens retains its original coordinates.
        [-alpha, 1. - alpha].map(|weight| {
            let (s, c) = (phi + weight * dp).sin_cos();
            let z = z + weight * dz;
            let radius = (1. - z * z).sqrt();
            [c * radius, s * radius, z]
        })
    }
}

fn patch(frame: &Frame<'_>, lens: usize, phi: f32, z: f32) -> [f32; 25] {
    // Five columns share the same azimuth across all rows.
    let columns = PATCH.map(|p| (phi + p).sin_cos());
    let mut values = [0.; 25];
    for (row, dz) in values.as_chunks_mut::<5>().0.iter_mut().zip(PATCH) {
        let z = z + dz;
        let radius = (1. - z * z).sqrt();
        for (out, (s, c)) in row.iter_mut().zip(columns) {
            let [r, g, b] = frame.sample(lens, [c * radius, s * radius, z], false);
            *out = (0.299 * r + 0.587 * g + 0.114 * b) / 255.;
        }
    }
    values
}

fn displacement(frame: &Frame<'_>, phi: f32) -> Offset {
    let reference = patch(frame, 0, phi, 0.);
    let mean = reference.iter().sum::<f32>() / 25.;
    if reference.iter().map(|v| (v - mean).powi(2)).sum::<f32>() < 25. * 1e-8 {
        return [0.; 2];
    }
    let cost = |[dp, dz]: Offset| {
        let other = patch(frame, 1, phi + dp, dz);
        // Var(front - rear) removes the mean exposure difference.
        let mut sum = 0.;
        let mut square = 0.;
        for (l, r) in reference.iter().zip(other) {
            let diff = l - r;
            sum += diff;
            square += diff * diff;
        }
        (square / 25. - (sum / 25.).powi(2)).max(0.) + 0.1 * (dp * dp + dz * dz)
    };
    let mut best = [0.; 2];
    let initial = cost(best);
    let mut score = initial;
    for step in [0.008, 0.002] {
        let [p, z] = best;
        for row in -2..=2 {
            for col in -2..=2 {
                if row == 0 && col == 0 {
                    continue;
                }
                let candidate = [p + col as f32 * step, z + row as f32 * step];
                let error = cost(candidate);
                if error < score {
                    score = error;
                    best = candidate;
                }
            }
        }
    }
    let confidence = (2. * (initial - score) / initial.max(0.0001)).clamp(0., 1.);
    best.map(|v| v * confidence)
}
