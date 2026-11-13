package main

import (
	"encoding/binary"
	"math"
	"testing"
)

func wav16(values []int16, rate, channels int) []byte {
	b := make([]byte, 44+2*len(values))
	copy(b, "RIFF")
	binary.LittleEndian.PutUint32(b[4:], uint32(len(b)-8))
	copy(b[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(b[16:], 16)
	binary.LittleEndian.PutUint16(b[20:], 1)
	binary.LittleEndian.PutUint16(b[22:], uint16(channels))
	binary.LittleEndian.PutUint32(b[24:], uint32(rate))
	binary.LittleEndian.PutUint32(b[28:], uint32(rate*channels*2))
	binary.LittleEndian.PutUint16(b[32:], uint16(channels*2))
	binary.LittleEndian.PutUint16(b[34:], 16)
	copy(b[36:], "data")
	binary.LittleEndian.PutUint32(b[40:], uint32(len(values)*2))
	for i, v := range values {
		binary.LittleEndian.PutUint16(b[44+i*2:], uint16(v))
	}
	return b
}
func TestDecodeWAVDownmixAndTruncation(t *testing.T) {
	b := wav16([]int16{16384, 16384, -16384, -16384}, 44100, 2)
	pcm, rate, channels, err := decodeWAV(b)
	if err != nil || rate != 44100 || channels != 2 || len(pcm) != 2 || pcm[0] != 0.5 || pcm[1] != -0.5 {
		t.Fatalf("decode: %v %d %d %v", pcm, rate, channels, err)
	}
	if _, _, _, err = decodeWAV(b[:len(b)-1]); err == nil {
		t.Fatal("expected truncated chunk to fail")
	}
}
func TestDescriptorsDistinguishPitch(t *testing.T) {
	low := make([]float64, 4096)
	high := make([]float64, 4096)
	for i := range low {
		low[i] = 0.5 * math.Sin(2*math.Pi*220*float64(i)/44100)
		high[i] = 0.5 * math.Sin(2*math.Pi*4000*float64(i)/44100)
	}
	_, rms, _, lo, _ := describe(low, 44100)
	_, _, _, hi, _ := describe(high, 44100)
	if rms < 0.3 || rms > 0.4 || hi <= lo {
		t.Fatalf("rms=%v low=%v high=%v", rms, lo, hi)
	}
}
func TestProjectionFiniteForIdenticalAndDistinct(t *testing.T) {
	s := []Sample{{features: []float64{1, 2}}, {features: []float64{1, 2}}, {features: []float64{3, 4}}}
	project(s)
	for _, p := range s {
		if math.IsNaN(p.X) || math.IsNaN(p.Y) || p.X < 0 || p.X > 1 || p.Y < 0 || p.Y > 1 {
			t.Fatalf("bad projection %+v", p)
		}
	}
	if s[0].X == s[2].X {
		t.Fatal("distinct observations collapsed")
	}
}
