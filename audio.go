package main

import (
	"encoding/binary"
	"fmt"
	"math"
)

// decodeWAV accepts ordinary integer PCM and 32-bit float RIFF/WAVE, downmixing channels for analysis.
func decodeWAV(data []byte) ([]float64, int, int, error) {
	if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return nil, 0, 0, fmt.Errorf("not a RIFF/WAVE file")
	}
	var format, channels, bits int
	var rate int
	var pcm []byte
	for off := 12; off+8 <= len(data); {
		size := int(binary.LittleEndian.Uint32(data[off+4 : off+8]))
		start := off + 8
		if size > len(data)-start {
			return nil, 0, 0, fmt.Errorf("truncated WAV chunk")
		}
		chunk := data[start : start+size]
		switch string(data[off : off+4]) {
		case "fmt ":
			if len(chunk) < 16 {
				return nil, 0, 0, fmt.Errorf("short WAV format chunk")
			}
			format = int(binary.LittleEndian.Uint16(chunk))
			channels = int(binary.LittleEndian.Uint16(chunk[2:]))
			rate = int(binary.LittleEndian.Uint32(chunk[4:]))
			bits = int(binary.LittleEndian.Uint16(chunk[14:]))
			// WAVE_FORMAT_EXTENSIBLE stores the actual format in the subformat GUID.
			if format == 0xfffe && len(chunk) >= 40 {
				format = int(binary.LittleEndian.Uint16(chunk[24:]))
			}
		case "data":
			pcm = chunk
		}
		off = start + size + (size & 1)
	}
	if channels < 1 || channels > 32 || rate < 1 || pcm == nil || !((format == 1 && (bits == 8 || bits == 16 || bits == 24 || bits == 32)) || (format == 3 && bits == 32)) {
		return nil, 0, 0, fmt.Errorf("unsupported WAV format (format=%d bits=%d channels=%d rate=%d)", format, bits, channels, rate)
	}
	bps := bits / 8
	frames := len(pcm) / (channels * bps)
	out := make([]float64, frames)
	for i := 0; i < frames; i++ {
		var sum float64
		for c := 0; c < channels; c++ {
			p := (i*channels + c) * bps
			var v float64
			switch {
			case format == 3:
				v = float64(math.Float32frombits(binary.LittleEndian.Uint32(pcm[p:])))
				if math.IsNaN(v) || math.IsInf(v, 0) {
					v = 0
				}
			case bits == 8:
				v = float64(int(pcm[p])-128) / 128
			case bits == 16:
				v = float64(int16(binary.LittleEndian.Uint16(pcm[p:]))) / 32768
			case bits == 24:
				n := int32(pcm[p]) | int32(pcm[p+1])<<8 | int32(pcm[p+2])<<16
				if n&0x800000 != 0 {
					n |= ^int32(0xffffff)
				}
				v = float64(n) / 8388608
			case bits == 32:
				v = float64(int32(binary.LittleEndian.Uint32(pcm[p:]))) / 2147483648
			}
			sum += v
		}
		out[i] = sum / float64(channels)
	}
	return out, rate, channels, nil
}

// describe measures dynamics, temporal shape and averaged spectral distribution.
// The spectral centroid is normalized by Nyquist so that 0..1 is comparable across rates.
func describe(samples []float64, rate int) ([]float64, float64, float64, float64, float64) {
	var energy, peak, zcr, first, last float64
	n := len(samples)
	split := n / 4
	if split < 1 {
		split = 1
	}
	for i, v := range samples {
		energy += v * v
		peak = math.Max(peak, math.Abs(v))
		if i > 0 && ((v >= 0) != (samples[i-1] >= 0)) {
			zcr++
		}
		if i < split {
			first += v * v
		}
		if i >= n-split {
			last += v * v
		}
	}
	rms := math.Sqrt(energy / float64(n))
	zcr /= float64(n)
	first = math.Sqrt(first / float64(split))
	last = math.Sqrt(last / float64(split))
	const window = 512
	step := n / 1024
	if step < window/2 {
		step = window / 2
	}
	var bands [4]float64
	var centroid, total float64
	count := 0
	for start := 0; start < n; start += step {
		// FFT over a Hann window; zero-pad the final short frame.
		frame := make([]complex128, window)
		for j := 0; j < window && start+j < n; j++ {
			w := 0.5 - 0.5*math.Cos(2*math.Pi*float64(j)/float64(window-1))
			frame[j] = complex(samples[start+j]*w, 0)
		}
		fft(frame)
		for k := 1; k < window/2; k++ {
			mag := math.Hypot(real(frame[k]), imag(frame[k]))
			freq := float64(k) / float64(window/2)
			centroid += freq * mag
			total += mag
			band := int(freq * 4)
			if band > 3 {
				band = 3
			}
			bands[band] += mag
		}
		count++
		if count >= 1024 {
			break
		}
	}
	brightness := 0.0
	if total > 0 {
		brightness = centroid / total
		for i := range bands {
			bands[i] /= total
		}
	}
	return []float64{rms, peak, zcr, first, last, brightness, bands[0], bands[1], bands[2], bands[3]}, rms, peak, brightness, zcr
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
	for width := 2; width <= n; width *= 2 {
		angle := -2 * math.Pi / float64(width)
		step := complex(math.Cos(angle), math.Sin(angle))
		for base := 0; base < n; base += width {
			w := complex(1, 0)
			for j := 0; j < width/2; j++ {
				u, v := a[base+j], w*a[base+j+width/2]
				a[base+j], a[base+j+width/2] = u+v, u-v
				w *= step
			}
		}
	}
}
