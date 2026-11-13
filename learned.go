package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"os"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

type analysisManifestEntry struct {
	ID          string `json:"id"`
	Path        string `json:"path"`
	Fingerprint string `json:"fingerprint"`
}
type analysisManifest struct {
	Samples []analysisManifestEntry `json:"samples"`
}
type learnedSample struct {
	ID          string    `json:"id"`
	Fingerprint string    `json:"fingerprint"`
	Embedding   []float64 `json:"embedding"`
	X           *float64  `json:"x"`
	Y           *float64  `json:"y"`
}
type learnedOutput struct {
	SchemaVersion int `json:"schema_version"`
	Provenance    struct {
		ModelType string `json:"model_type"`
	} `json:"provenance"`
	Samples []learnedSample `json:"samples"`
	Errors  []struct {
		ID    string `json:"id"`
		Error string `json:"error"`
	} `json:"errors"`
}

// ExportAnalysisManifest lets the user run the optional sidecar explicitly.
func (a *App) ExportAnalysisManifest() error {
	a.awaitReady()
	lib := a.GetLibrary()
	if len(lib.Samples) == 0 {
		return fmt.Errorf("scan a library first")
	}
	path, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{Title: "Save analysis manifest", DefaultFilename: "sample-space-input.json", Filters: []runtime.FileFilter{{DisplayName: "JSON", Pattern: "*.json"}}})
	if err != nil || path == "" {
		return err
	}
	manifest := analysisManifest{Samples: make([]analysisManifestEntry, 0, len(lib.Samples))}
	for _, s := range lib.Samples {
		manifest.Samples = append(manifest.Samples, analysisManifestEntry{s.ID, s.Path, s.Fingerprint})
	}
	b, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0600)
}
func (a *App) ChooseAnalysis() (string, error) {
	a.awaitReady()
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{Title: "Choose learned analysis output", Filters: []runtime.FileFilter{{DisplayName: "JSON", Pattern: "*.json"}}})
}

// ImportAnalysis atomically replaces positions only when every scanned file matches the output.
func (a *App) ImportAnalysis(path string) (Library, error) {
	a.awaitReady()
	stat, err := os.Stat(path)
	if err != nil {
		return Library{}, err
	}
	if stat.Size() > maxAudioBytes {
		return Library{}, fmt.Errorf("analysis file exceeds 128 MiB")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return Library{}, err
	}
	var output learnedOutput
	if err = json.Unmarshal(b, &output); err != nil {
		return Library{}, fmt.Errorf("invalid analysis JSON: %w", err)
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if output.SchemaVersion != 1 || output.Provenance.ModelType != "CLAP" {
		return Library{}, fmt.Errorf("unsupported analysis format")
	}
	if len(a.library.Samples) < 3 || len(output.Samples) != len(a.library.Samples) {
		return Library{}, fmt.Errorf("analysis must cover every current sample and contain at least three samples")
	}
	indexed := make(map[string]learnedSample, len(output.Samples))
	dims := 0
	minX, minY := math.Inf(1), math.Inf(1)
	maxX, maxY := math.Inf(-1), math.Inf(-1)
	for _, s := range output.Samples {
		if _, ok := indexed[s.ID]; ok {
			return Library{}, fmt.Errorf("duplicate sample ID in analysis")
		}
		if s.X == nil || s.Y == nil || math.IsNaN(*s.X) || math.IsInf(*s.X, 0) || math.IsNaN(*s.Y) || math.IsInf(*s.Y, 0) || len(s.Embedding) == 0 {
			return Library{}, fmt.Errorf("invalid coordinates or embedding")
		}
		if dims == 0 {
			dims = len(s.Embedding)
		}
		if len(s.Embedding) != dims {
			return Library{}, fmt.Errorf("inconsistent embedding dimensions")
		}
		for _, v := range s.Embedding {
			if math.IsNaN(v) || math.IsInf(v, 0) {
				return Library{}, fmt.Errorf("invalid embedding")
			}
		}
		indexed[s.ID] = s
		minX = math.Min(minX, *s.X)
		maxX = math.Max(maxX, *s.X)
		minY = math.Min(minY, *s.Y)
		maxY = math.Max(maxY, *s.Y)
	}
	for _, s := range a.library.Samples {
		v, ok := indexed[s.ID]
		if !ok || v.Fingerprint == "" || v.Fingerprint != s.Fingerprint {
			return Library{}, fmt.Errorf("analysis does not match the current library: %s", s.Name)
		}
		info, err := os.Stat(s.Path)
		if err != nil || info.Size() > maxAudioBytes {
			return Library{}, fmt.Errorf("cannot verify current sample: %s", s.Name)
		}
		data, err := os.ReadFile(s.Path)
		if err != nil {
			return Library{}, fmt.Errorf("cannot verify current sample: %s", s.Name)
		}
		digest := sha256.Sum256(data)
		if fmt.Sprintf("%x", digest) != s.Fingerprint {
			return Library{}, fmt.Errorf("sample changed since scan: %s", s.Name)
		}
	}
	for i := range a.library.Samples {
		s := &a.library.Samples[i]
		v := indexed[s.ID]
		s.X = 0.5
		s.Y = 0.5
		if maxX > minX {
			s.X = (*v.X - minX) / (maxX - minX)
		}
		if maxY > minY {
			s.Y = (*v.Y - minY) / (maxY - minY)
		}
		s.embedding = v.Embedding
	}
	a.library.Projection = "CLAP embeddings projected with UMAP (imported)"
	return a.library, nil
}
