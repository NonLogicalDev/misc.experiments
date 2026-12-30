package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"math"
	"os"
)

// SoundCharacter contains measured signal descriptors, not inferred instrument labels.
// Nil means the signal was silent, too short, or unsuitable for that estimate.
const soundCharacterVersion = 1

var errCharacterSourceChanged = errors.New("source changed since catalog scan")

type SoundCharacter struct {
	Version           int      `json:"version"`
	SpectralFlatness  *float64 `json:"spectralFlatness"`  // geometric / arithmetic power, 0–1
	SpectralFlux      *float64 `json:"spectralFlux"`      // positive change of normalized spectra, 0–1
	SpectralRolloff   *float64 `json:"spectralRolloff"`   // 85% cumulative spectral power, Hz
	SpectralBandwidth *float64 `json:"spectralBandwidth"` // weighted frequency deviation, Hz
	AttackMs          *float64 `json:"attackMs"`          // 10–90% of peak 10 ms RMS envelope, ms
	CrestFactor       *float64 `json:"crestFactor"`       // absolute peak / RMS
	PitchHz           *float64 `json:"pitchHz"`           // estimate only when periodicity is strong
	PitchConfidence   *float64 `json:"pitchConfidence"`   // normalized autocorrelation, 0–1
	Periodicity       *float64 `json:"periodicity"`       // normalized autocorrelation, 0–1
}

func number(v float64) *float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	return &v
}

// Measure only an unchanged file; cache refresh must not reuse an old embedding
// against new bytes just because file size and modification time happen to match.
func measureCharacterFile(path, expected string) (*SoundCharacter, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.Size() > maxAudioBytes {
		return nil, fmt.Errorf("file exceeds 128 MiB")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(data)
	if expected == "" || fmt.Sprintf("%x", digest) != expected {
		return nil, errCharacterSourceChanged
	}
	pcm, rate, _, err := decodeAudio(path, data)
	if err != nil {
		return nil, err
	}
	return measureSoundCharacter(pcm, rate), nil
}

func measureSoundCharacter(samples []float64, rate int) *SoundCharacter {
	c := &SoundCharacter{Version: soundCharacterVersion}
	if len(samples) == 0 || rate <= 0 {
		return c
	}
	energy, peak := 0.0, 0.0
	for _, v := range samples {
		energy += v * v
		peak = math.Max(peak, math.Abs(v))
	}
	rms := math.Sqrt(energy / float64(len(samples)))
	if rms < 1e-8 || peak < 1e-8 {
		return c
	}
	c.CrestFactor = number(peak / rms)
	// Smooth amplitude with non-overlapping 10 ms RMS windows. The first 90%
	// crossing avoids treating later echoes as the beginning of the attack.
	frame := rate / 100
	if frame < 1 {
		frame = 1
	}
	envelopeAt := func(start int) float64 {
		end := start + frame
		if end > len(samples) {
			end = len(samples)
		}
		e := 0.0
		for _, v := range samples[start:end] {
			e += v * v
		}
		return math.Sqrt(e / float64(end-start))
	}
	maxEnvelope := 0.0
	for start := 0; start < len(samples); start += frame {
		maxEnvelope = math.Max(maxEnvelope, envelopeAt(start))
	}
	low, high := -1, -1
	for start := 0; start < len(samples); start += frame {
		i, v := start/frame, envelopeAt(start)
		if low < 0 && v >= maxEnvelope*.1 {
			low = i
		}
		if v >= maxEnvelope*.9 {
			high = i
			break
		}
	}
	if low >= 0 && high >= low {
		c.AttackMs = number(float64(high-low) * float64(frame) * 1000 / float64(rate))
	}

	const window = 1024
	hop := window / 2
	if len(samples)/hop > 512 {
		hop = len(samples) / 512
	}
	var flat, roll, bandwidth, flux float64
	frames, fluxFrames := 0, 0
	var previous []float64
	for start := 0; start < len(samples); start += hop {
		a := make([]complex128, window)
		for j := 0; j < window && start+j < len(samples); j++ {
			w := .5 - .5*math.Cos(2*math.Pi*float64(j)/float64(window-1))
			a[j] = complex(samples[start+j]*w, 0)
		}
		fft(a)
		powers := make([]float64, window/2)
		sum := 0.0
		for i := 1; i < len(powers); i++ {
			p := real(a[i])*real(a[i]) + imag(a[i])*imag(a[i])
			powers[i] = p
			sum += p
		}
		if sum < 1e-16 {
			continue
		}
		logsum, meanFreq, meanSquare := 0.0, 0.0, 0.0
		for i := 1; i < len(powers); i++ {
			p := powers[i]
			f := float64(i*rate) / window
			logsum += math.Log(math.Max(p, 1e-20))
			meanFreq += f * p
			meanSquare += f * f * p
		}
		meanFreq /= sum
		meanSquare /= sum
		flat += math.Exp(logsum/float64(len(powers)-1)) / (sum / float64(len(powers)-1))
		bandwidth += math.Sqrt(math.Max(0, meanSquare-meanFreq*meanFreq))
		accum := 0.0
		for i := 1; i < len(powers); i++ {
			accum += powers[i]
			if accum >= sum*.85 {
				roll += float64(i*rate) / window
				break
			}
		}
		current := make([]float64, len(powers))
		for i := 1; i < len(powers); i++ {
			current[i] = powers[i] / sum
		}
		if previous != nil {
			change := 0.0
			for i := 1; i < len(current); i++ {
				change += math.Max(0, current[i]-previous[i])
			}
			flux += math.Min(1, change)
			fluxFrames++
		}
		previous = current
		frames++
	}
	if frames > 0 {
		c.SpectralFlatness = number(math.Min(1, flat/float64(frames)))
		c.SpectralRolloff = number(roll / float64(frames))
		c.SpectralBandwidth = number(bandwidth / float64(frames))
	}
	if fluxFrames > 0 {
		c.SpectralFlux = number(flux / float64(fluxFrames))
	}
	if pitch, confidence, ok := estimatePeriodicity(samples, rate); ok {
		c.Periodicity = number(confidence)
		c.PitchConfidence = number(confidence)
		if pitch > 0 && confidence >= .70 {
			c.PitchHz = number(pitch)
		}
	}
	return c
}

// Analyze a 128 ms window at 8 kHz. A windowed-sinc low-pass filter avoids
// aliasing source frequencies into the pitch range during downsampling.
func estimatePeriodicity(samples []float64, rate int) (float64, float64, bool) {
	const target = 8000
	const size = 1024
	if rate < target || len(samples)*target/rate < size {
		return 0, 0, false
	}
	// Use the strongest among a small number of candidate windows, sampled
	// across the file, to avoid estimating the trailing silence of one-shots.
	available := len(samples)*target/rate - size
	bestEnergy := 0.0
	var best []float64
	cutoff := math.Min(1, float64(target)/float64(rate)) * .94
	for candidate := 0; candidate < 5; candidate++ {
		offset := available * candidate / 4
		frame := make([]float64, size)
		mean := 0.0
		for i := range frame {
			pos := float64((offset+i)*rate) / target
			center := int(math.Floor(pos))
			sum, weight := 0.0, 0.0
			for j := center - 15; j <= center+16; j++ {
				if j < 0 || j >= len(samples) {
					continue
				}
				d := pos - float64(j)
				if math.Abs(d) >= 16 {
					continue
				}
				x := math.Pi * d * cutoff
				sinc := 1.0
				if x != 0 {
					sinc = math.Sin(x) / x
				}
				w := cutoff * sinc * (.5 + .5*math.Cos(math.Pi*d/16))
				sum += samples[j] * w
				weight += w
			}
			if weight != 0 {
				frame[i] = sum / weight
			}
			mean += frame[i]
		}
		mean /= size
		energy := 0.0
		for i := range frame {
			frame[i] -= mean
			energy += frame[i] * frame[i]
		}
		if energy > bestEnergy {
			bestEnergy = energy
			best = frame
		}
	}
	if bestEnergy/size < 1e-12 {
		return 0, 0, false
	}
	const minLag = 8   // 1000 Hz
	const maxLag = 133 // about 60 Hz
	var scores [maxLag + 2]float64
	maximum := 0.0
	for lag := minLag; lag <= maxLag+1; lag++ {
		dot, left, right := 0.0, 0.0, 0.0
		for i := 0; i < size-lag; i++ {
			x, y := best[i], best[i+lag]
			dot += x * y
			left += x * x
			right += y * y
		}
		if left > 0 && right > 0 {
			scores[lag] = math.Max(0, dot/math.Sqrt(left*right))
		}
		if lag <= maxLag && scores[lag] > maximum {
			maximum = scores[lag]
		}
	}
	chosen := 0
	for lag := minLag + 1; lag < maxLag; lag++ {
		if scores[lag] >= maximum*.90 && scores[lag] >= scores[lag-1] && scores[lag] >= scores[lag+1] {
			chosen = lag
			break
		}
	}
	if chosen == 0 {
		return 0, maximum, true
	}
	// Quadratic interpolation reduces integer-lag pitch quantization.
	delta := 0.0
	denominator := scores[chosen-1] - 2*scores[chosen] + scores[chosen+1]
	if math.Abs(denominator) > 1e-12 {
		delta = .5 * (scores[chosen-1] - scores[chosen+1]) / denominator
		delta = math.Max(-.5, math.Min(.5, delta))
	}
	return float64(target) / (float64(chosen) + delta), scores[chosen], true
}
