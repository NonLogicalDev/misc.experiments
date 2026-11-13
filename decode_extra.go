package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
)

// externalTool supports Finder-launched macOS apps, which often lack the user's shell PATH.
func externalTool(name string) (string, error) {
	if p, err := exec.LookPath(name); err == nil {
		return p, nil
	}
	home, _ := os.UserHomeDir()
	for _, dir := range []string{filepath.Join(home, ".nix-profile/bin"), "/opt/homebrew/bin", "/usr/local/bin"} {
		p := filepath.Join(dir, name)
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0 {
			return p, nil
		}
	}
	return "", fmt.Errorf("%s is required to decode this audio format", name)
}
func runAudioTool(tool string, limit int64, args ...string) ([]byte, error) {
	p, err := externalTool(tool)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(p, args...)
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	data, readErr := io.ReadAll(io.LimitReader(out, limit+1))
	tooLarge := int64(len(data)) > limit
	if tooLarge || readErr != nil {
		_ = cmd.Process.Kill()
	}
	waitErr := cmd.Wait()
	if tooLarge {
		return nil, fmt.Errorf("decoded audio exceeds %d MiB limit", limit>>20)
	}
	if readErr != nil {
		return nil, readErr
	}
	if waitErr != nil {
		return nil, fmt.Errorf("%s failed: %s", tool, stderr.String())
	}
	return data, nil
}
func audioInfo(path string) (int, int, error) {
	b, err := runAudioTool("ffprobe", 1<<20, "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate,channels", "-of", "json", path)
	if err != nil {
		return 0, 0, err
	}
	var doc struct {
		Streams []struct {
			SampleRate string `json:"sample_rate"`
			Channels   int    `json:"channels"`
		} `json:"streams"`
	}
	if err = json.Unmarshal(b, &doc); err != nil || len(doc.Streams) == 0 {
		return 0, 0, fmt.Errorf("no readable audio stream")
	}
	rate, err := strconv.Atoi(doc.Streams[0].SampleRate)
	ch := doc.Streams[0].Channels
	if err != nil || rate < 8000 || rate > 192000 || ch < 1 || ch > 32 {
		return 0, 0, fmt.Errorf("unsupported audio sample rate or channel count")
	}
	return rate, ch, nil
}
func decodeAudio(path string, original []byte) ([]float64, int, int, error) {
	if samples, rate, ch, err := decodeWAV(original); err == nil {
		return samples, rate, ch, nil
	}
	rate, ch, err := audioInfo(path)
	if err != nil {
		return nil, 0, 0, err
	}
	data, err := runAudioTool("ffmpeg", 128<<20, "-v", "error", "-nostdin", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", strconv.Itoa(rate), "-f", "f32le", "pipe:1")
	if err != nil {
		return nil, 0, 0, err
	}
	if len(data)%4 != 0 {
		return nil, 0, 0, fmt.Errorf("incomplete decoded audio")
	}
	samples := make([]float64, len(data)/4)
	for i := range samples {
		v := float64(math.Float32frombits(binary.LittleEndian.Uint32(data[4*i:])))
		if math.IsNaN(v) || math.IsInf(v, 0) {
			v = 0
		}
		samples[i] = v
	}
	return samples, rate, ch, nil
}
func playbackWAV(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if _, _, _, e := decodeWAV(data); e == nil {
		return data, nil
	}
	// RIFF headers emitted to pipes contain an unknown length. Construct a
	// correct header from the bounded PCM result so browser audio can seek.
	pcm, err := runAudioTool("ffmpeg", 128<<20, "-v", "error", "-nostdin", "-i", path, "-map", "0:a:0", "-ac", "2", "-ar", "44100", "-f", "s16le", "pipe:1")
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	out.WriteString("RIFF")
	_ = binary.Write(&out, binary.LittleEndian, uint32(len(pcm)+36))
	out.WriteString("WAVEfmt ")
	_ = binary.Write(&out, binary.LittleEndian, uint32(16))
	_ = binary.Write(&out, binary.LittleEndian, uint16(1))
	_ = binary.Write(&out, binary.LittleEndian, uint16(2))
	_ = binary.Write(&out, binary.LittleEndian, uint32(44100))
	_ = binary.Write(&out, binary.LittleEndian, uint32(176400))
	_ = binary.Write(&out, binary.LittleEndian, uint16(4))
	_ = binary.Write(&out, binary.LittleEndian, uint16(16))
	out.WriteString("data")
	_ = binary.Write(&out, binary.LittleEndian, uint32(len(pcm)))
	out.Write(pcm)
	return out.Bytes(), nil
}
