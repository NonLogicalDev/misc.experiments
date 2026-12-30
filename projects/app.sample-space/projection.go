package main

import "math"

// project produces a deterministic PCA baseline. It does not claim to preserve semantic similarity.
func project(samples []Sample) {
	if len(samples) == 0 {
		return
	}
	d := len(samples[0].features)
	means := make([]float64, d)
	scales := make([]float64, d)
	for _, s := range samples {
		for j, v := range s.features {
			means[j] += v
		}
	}
	for j := range means {
		means[j] /= float64(len(samples))
	}
	for _, s := range samples {
		for j, v := range s.features {
			x := v - means[j]
			scales[j] += x * x
		}
	}
	for j := range scales {
		scales[j] = math.Sqrt(scales[j] / float64(len(samples)))
		if scales[j] < 1e-12 {
			scales[j] = 1
		}
	}
	cov := make([][]float64, d)
	for j := range cov {
		cov[j] = make([]float64, d)
	}
	for _, s := range samples {
		for i := 0; i < d; i++ {
			for j := 0; j < d; j++ {
				cov[i][j] += (s.features[i] - means[i]) / scales[i] * (s.features[j] - means[j]) / scales[j]
			}
		}
	}
	axes := make([][]float64, 2)
	for axis := 0; axis < 2; axis++ {
		v := make([]float64, d)
		for i := range v {
			v[i] = math.Sin(float64((i + 1) * (axis + 1)))
		}
		for iter := 0; iter < 100; iter++ {
			next := make([]float64, d)
			for i := 0; i < d; i++ {
				for j := 0; j < d; j++ {
					next[i] += cov[i][j] * v[j]
				}
			}
			for _, prior := range axes[:axis] {
				var dot float64
				for i := range next {
					dot += next[i] * prior[i]
				}
				for i := range next {
					next[i] -= dot * prior[i]
				}
			}
			var norm float64
			for _, x := range next {
				norm += x * x
			}
			norm = math.Sqrt(norm)
			if norm < 1e-12 {
				break
			}
			for i := range next {
				v[i] = next[i] / norm
			}
		}
		axes[axis] = v
	}
	coords := make([][2]float64, len(samples))
	min := [2]float64{math.Inf(1), math.Inf(1)}
	max := [2]float64{math.Inf(-1), math.Inf(-1)}
	for i, s := range samples {
		for a := 0; a < 2; a++ {
			for j, v := range s.features {
				coords[i][a] += (v - means[j]) / scales[j] * axes[a][j]
			}
			min[a] = math.Min(min[a], coords[i][a])
			max[a] = math.Max(max[a], coords[i][a])
		}
	}
	for i := range samples {
		xy := [2]float64{0.5, 0.5}
		for a := 0; a < 2; a++ {
			if max[a]-min[a] > 1e-12 {
				xy[a] = (coords[i][a] - min[a]) / (max[a] - min[a])
			}
		}
		samples[i].X = xy[0]
		samples[i].Y = xy[1]
	}
}
