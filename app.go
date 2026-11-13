package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"sample-space/fingerprint"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

const maxAudioBytes = 128 << 20

type Sample struct {
	ID               string  `json:"id"`
	Name             string  `json:"name"`
	Path             string  `json:"path"`
	Duration         float64 `json:"duration"`
	SampleRate       int     `json:"sampleRate"`
	Channels         int     `json:"channels"`
	RMS              float64 `json:"rms"`
	Peak             float64 `json:"peak"`
	Brightness       float64 `json:"brightness"`
	ZeroCrossingRate float64 `json:"zeroCrossingRate"`
	X                float64 `json:"x"`
	Y                float64 `json:"y"`
	AnalysisStatus   string  `json:"analysisStatus"`
	Fingerprint      string  `json:"fingerprint"`
	features         []float64
	embedding        []float64
}

type Library struct {
	Root       string   `json:"root"`
	Samples    []Sample `json:"samples"`
	Errors     []string `json:"errors"`
	Projection string   `json:"projection"`
}

type App struct {
	ctx     context.Context
	mu      sync.RWMutex
	library Library
}

func NewApp() *App {
	return &App{library: Library{Samples: []Sample{}, Errors: []string{}, Projection: "PCA of standardized audio descriptors (baseline)"}}
}
func (a *App) startup(ctx context.Context) { a.ctx = ctx }
func (a *App) ChooseDirectory() (string, error) {
	return runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{Title: "Choose a sample folder"})
}
func (a *App) GetLibrary() Library { a.mu.RLock(); defer a.mu.RUnlock(); return a.library }

// ScanDirectory replaces the current in-memory library only after the scan finishes.
func (a *App) ScanDirectory(root string) (Library, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return Library{}, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return Library{}, err
	}
	if !info.IsDir() {
		return Library{}, fmt.Errorf("not a directory: %s", abs)
	}
	lib := Library{Root: abs, Samples: []Sample{}, Errors: []string{}, Projection: "PCA of standardized audio descriptors (baseline)"}
	err = filepath.WalkDir(abs, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			lib.Errors = append(lib.Errors, fmt.Sprintf("%s: %v", path, walkErr))
			return nil
		}
		if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 || !strings.EqualFold(filepath.Ext(path), ".wav") {
			return nil
		}
		s, err := analyzeFile(path)
		if err != nil {
			lib.Errors = append(lib.Errors, fmt.Sprintf("%s: %v", path, err))
			return nil
		}
		lib.Samples = append(lib.Samples, s)
		return nil
	})
	if err != nil {
		return Library{}, err
	}
	project(lib.Samples)
	a.mu.Lock()
	a.library = lib
	a.mu.Unlock()
	return lib, nil
}

// ReadAudio accepts only IDs returned by the current scan, never an arbitrary path.
func (a *App) ReadAudio(id string) (string, error) {
	a.mu.RLock()
	path := ""
	for _, s := range a.library.Samples {
		if s.ID == id {
			path = s.Path
			break
		}
	}
	a.mu.RUnlock()
	if path == "" {
		return "", fmt.Errorf("sample not found")
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if info.Size() > maxAudioBytes {
		return "", fmt.Errorf("sample exceeds size limit")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return "data:audio/wav;base64," + base64.StdEncoding.EncodeToString(data), nil
}
func analyzeFile(path string) (Sample, error) {
	info, err := os.Stat(path)
	if err != nil {
		return Sample{}, err
	}
	if info.Size() > maxAudioBytes {
		return Sample{}, fmt.Errorf("file exceeds 128 MiB limit")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return Sample{}, err
	}
	samples, rate, channels, err := decodeWAV(data)
	if err != nil {
		return Sample{}, err
	}
	if len(samples) == 0 {
		return Sample{}, fmt.Errorf("empty audio")
	}
	f, rms, peak, brightness, zcr := describe(samples, rate)
	id := sha256.Sum256([]byte(path))
	digest := sha256.Sum256(data)
	return Sample{ID: fmt.Sprintf("%x", id[:16]), Name: filepath.Base(path), Path: path, Duration: float64(len(samples)) / float64(rate), SampleRate: rate, Channels: channels, RMS: rms, Peak: peak, Brightness: brightness, ZeroCrossingRate: zcr, AnalysisStatus: "analyzed", Fingerprint: fmt.Sprintf("%x", digest), features: f}, nil
}

// FingerprintMatch is an experimental local landmark match. Votes are not a calibrated confidence.
type FingerprintMatch struct {
	SampleID      string  `json:"sampleId"`
	Name          string  `json:"name"`
	OffsetSeconds float64 `json:"offsetSeconds"`
	Votes         int     `json:"votes"`
}

func (a *App) ChooseAudio() (string, error) {
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{Title: "Choose a WAV excerpt", Filters: []runtime.FileFilter{{DisplayName: "WAV audio", Pattern: "*.wav;*.WAV"}}})
}

// MatchAudio compares a chosen excerpt against the current library. It never queries an external catalog.
func (a *App) MatchAudio(path string) ([]FingerprintMatch, error) {
	read := func(path string) ([]fingerprint.Landmark, error) {
		info, err := os.Stat(path)
		if err != nil {
			return nil, err
		}
		if info.Size() > maxAudioBytes {
			return nil, fmt.Errorf("file exceeds 128 MiB limit")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		pcm, rate, _, err := decodeWAV(data)
		if err != nil {
			return nil, err
		}
		return fingerprint.Fingerprint(pcm, rate)
	}
	query, err := read(path)
	if err != nil {
		return nil, err
	}
	if len(query) == 0 {
		return nil, fmt.Errorf("excerpt has no usable fingerprint landmarks")
	}
	lib := a.GetLibrary()
	matches := make([]FingerprintMatch, 0)
	for _, s := range lib.Samples {
		reference, err := read(s.Path)
		if err != nil {
			continue
		}
		result := fingerprint.Match(query, reference)
		if result.Votes > 0 {
			matches = append(matches, FingerprintMatch{s.ID, s.Name, result.OffsetSeconds, result.Votes})
		}
	}
	sort.Slice(matches, func(i, j int) bool { return matches[i].Votes > matches[j].Votes })
	if len(matches) > 20 {
		matches = matches[:20]
	}
	return matches, nil
}
