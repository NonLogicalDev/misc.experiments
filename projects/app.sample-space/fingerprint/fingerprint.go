// Package fingerprint implements an experimental local landmark fingerprint.
// It identifies repeated recordings or excerpts in an indexed local library;
// it is not a general music-identification service. Its robustness to noise,
// pitch shift, time stretch, compression and real-world recordings is untested.
package fingerprint

import (
	"errors"
	"math"
	"math/cmplx"
	"sort"
)

// Landmark is a frequency-pair hash and its anchor time in 10 ms units.
type Landmark struct {
	Hash uint64
	Time int
}

// MatchResult reports the offset of the query start relative to the reference.
// Votes are matching landmark pairs, not a calibrated confidence score.
type MatchResult struct {
	OffsetSeconds float64
	Votes         int
}

type peak struct {
	bin       int
	magnitude float64
}
type frame struct {
	time  int
	peaks []peak
}

// Fingerprint extracts frequency peak pairs from mono PCM. Samples must be finite
// normalized PCM. The input remains untouched. Sample rates from 8–192 kHz are
// accepted. Audio is resampled to a common rate before landmark extraction.
func Fingerprint(samples []float64, sampleRate int) ([]Landmark, error) {
	if sampleRate < 8000 || sampleRate > 192000 {
		return nil, errors.New("sample rate must be between 8000 and 192000 Hz")
	}
	for _, s := range samples {
		if math.IsNaN(s) || math.IsInf(s, 0) {
			return nil, errors.New("PCM contains non-finite value")
		}
	}
	if sampleRate != 16000 {
		samples = resample(samples, sampleRate, 16000)
		sampleRate = 16000
	}
	size := 1
	for size < sampleRate/20 {
		size <<= 1
	}
	hop := size / 4
	if len(samples) < size {
		return nil, nil
	}
	var frames []frame
	spectrum := make([]complex128, size)
	for start := 0; start+size <= len(samples); start += hop {
		for i := range spectrum {
			spectrum[i] = complex(samples[start+i]*(0.5-0.5*math.Cos(2*math.Pi*float64(i)/float64(size-1))), 0)
		}
		fft(spectrum)
		mags := make([]float64, size/2)
		maxMag := 0.0
		for i := 1; i < len(mags); i++ {
			mags[i] = cmplx.Abs(spectrum[i])
			if mags[i] > maxMag {
				maxMag = mags[i]
			}
		}
		if maxMag < 1e-6 {
			frames = append(frames, frame{})
			continue
		}
		var peaks []peak
		for i := 2; i < len(mags)-1; i++ {
			hz := float64(i*sampleRate) / float64(size)
			if hz < 80 || hz > 8000 || mags[i] < maxMag*0.08 {
				continue
			}
			if mags[i] > mags[i-1] && mags[i] >= mags[i+1] {
				peaks = append(peaks, peak{int(math.Round(hz / 20)), mags[i]})
			}
		}
		sort.Slice(peaks, func(i, j int) bool { return peaks[i].magnitude > peaks[j].magnitude })
		if len(peaks) > 5 {
			peaks = peaks[:5]
		}
		frames = append(frames, frame{int(math.Round(float64(start) * 100 / float64(sampleRate))), peaks})
	}
	var result []Landmark
	for i, a := range frames {
		for _, p := range a.peaks {
			for j := i + 1; j < len(frames) && j <= i+12; j++ {
				dt := frames[j].time - a.time
				if dt <= 0 || dt > 255 {
					continue
				}
				// Pair strongest three peaks in each future frame, limiting combinatorial growth.
				for k, q := range frames[j].peaks {
					if k == 3 {
						break
					}
					h := uint64(p.bin)<<32 | uint64(q.bin)<<16 | uint64(dt)
					result = append(result, Landmark{h, a.time})
				}
			}
		}
	}
	return result, nil
}

// resample applies a low-pass windowed sinc before decimation, so landmarks
// describe the same frequencies regardless of the source file's sample rate.
func resample(in []float64, source, target int) []float64 {
	if len(in) == 0 {
		return nil
	}
	out := make([]float64, int(math.Ceil(float64(len(in))*float64(target)/float64(source))))
	cutoff := math.Min(1, float64(target)/float64(source)) * 0.94
	const radius = 24
	for i := range out {
		position := float64(i) * float64(source) / float64(target)
		center := int(math.Floor(position))
		sum, weight := 0.0, 0.0
		for j := center - radius + 1; j <= center+radius; j++ {
			if j < 0 || j >= len(in) {
				continue
			}
			d := position - float64(j)
			if math.Abs(d) >= radius {
				continue
			}
			x := math.Pi * d * cutoff
			sinc := 1.0
			if x != 0 {
				sinc = math.Sin(x) / x
			}
			w := cutoff * sinc * (0.5 + 0.5*math.Cos(math.Pi*d/radius))
			sum += in[j] * w
			weight += w
		}
		if weight != 0 {
			out[i] = sum / weight
		}
	}
	return out
}

// Match uses offset voting. An offset is quantized to 20 ms; high vote counts
// should be compared with other candidates and verified by listening. No
// threshold is provided because it has not been calibrated on real libraries.
func Match(query, reference []Landmark) MatchResult {
	index := make(map[uint64][]int)
	for _, p := range reference {
		index[p.Hash] = append(index[p.Hash], p.Time)
	}
	votes := make(map[int]int)
	best := MatchResult{}
	for _, p := range query {
		positions := index[p.Hash]
		// Very common hashes offer little discrimination and cause quadratic work.
		if len(positions) > 200 {
			continue
		}
		seen := make(map[int]bool)
		for _, t := range positions {
			offset := int(math.Round(float64(t-p.Time) / 2))
			if seen[offset] {
				continue
			}
			seen[offset] = true
			votes[offset]++
			if votes[offset] > best.Votes {
				best = MatchResult{float64(offset) * 0.02, votes[offset]}
			}
		}
	}
	return best
}

func fft(a []complex128) {
	n := len(a)
	for i, j := 1, 0; i < n; i++ {
		bit := n >> 1
		for ; j&bit != 0; bit >>= 1 {
			j ^= bit
		}
		j ^= bit
		if i < j {
			a[i], a[j] = a[j], a[i]
		}
	}
	for length := 2; length <= n; length <<= 1 {
		step := cmplx.Exp(complex(0, -2*math.Pi/float64(length)))
		for i := 0; i < n; i += length {
			w := complex(1, 0)
			for j := 0; j < length/2; j++ {
				u, v := a[i+j], a[i+j+length/2]*w
				a[i+j] = u + v
				a[i+j+length/2] = u - v
				w *= step
			}
		}
	}
}
