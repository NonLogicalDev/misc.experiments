package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"

	"sample-space/fingerprint"
	"sync"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

const maxAudioBytes = 128 << 20

type Sample struct {
	ID                string          `json:"id"`
	Name              string          `json:"name"`
	Path              string          `json:"path"`
	Duration          float64         `json:"duration"`
	SampleRate        int             `json:"sampleRate"`
	Channels          int             `json:"channels"`
	RMS               float64         `json:"rms"`
	Peak              float64         `json:"peak"`
	Brightness        float64         `json:"brightness"`
	ZeroCrossingRate  float64         `json:"zeroCrossingRate"`
	X                 float64         `json:"x"`
	Y                 float64         `json:"y"`
	AnalysisStatus    string          `json:"analysisStatus"`
	Fingerprint       string          `json:"fingerprint"`
	FingerprintStatus string          `json:"fingerprintStatus"`
	Size              int64           `json:"size"`
	ModTime           int64           `json:"modTime"`
	Character         *SoundCharacter `json:"character"`
	features          []float64
	embedding         []float64
	embeddingVersion  string
	landmarks         []fingerprint.Landmark
	landmarkVersion   string
	landmarkCount     int
	landmarkSpool     string
}

type Library struct {
	Root       string   `json:"root"`
	Roots      []string `json:"roots"`
	Samples    []Sample `json:"samples"`
	Errors     []string `json:"errors"`
	Projection string   `json:"projection"`
}

type App struct {
	ctx            context.Context
	mu             sync.RWMutex
	library        Library
	storePath      string
	storeRevision  int64
	storeLoadError string
	deferStoreLoad bool
	ready          chan struct{}
	scan           ScanStatus
	learnedMu      sync.Mutex
	learnedState   LearnedStatus
	learnedCancel  context.CancelFunc
	autoLearn      bool
}

func NewApp() *App {
	// Wails invokes constructors while generating bindings. Only determine the
	// path here; opening or migrating the user's catalog belongs to OnStartup.
	return &App{storePath: defaultStorePath(), deferStoreLoad: true, autoLearn: true, ready: make(chan struct{}),
		library: Library{Roots: []string{}, Samples: []Sample{}, Errors: []string{}, Projection: baselineProjection}}
}

// A nil channel denotes an already-loaded test/store instance. The live app's
// immutable channel closes only after catalog loading and migration reservation.
func (a *App) awaitReady() {
	if a.ready != nil {
		<-a.ready
	}
}
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	if a.deferStoreLoad {
		loaded := newAppWithStore(a.storePath)
		a.mu.Lock()
		a.library = loaded.library
		a.storeRevision = loaded.storeRevision
		a.storeLoadError = loaded.storeLoadError
		a.deferStoreLoad = false
		a.mu.Unlock()
	}
	// Existing catalogs acquire new descriptors in the background without
	// invalidating their learned vectors or fingerprint index.
	a.mu.RLock()
	snapshot := append([]Sample(nil), a.library.Samples...)
	a.mu.RUnlock()
	for _, sample := range snapshot {
		if sample.Character == nil || sample.Character.Version != soundCharacterVersion {
			if a.reserveScan() == nil {
				go a.runCharacterMigration()
			}
			break
		}
	}
	if a.ready != nil {
		close(a.ready)
	}
}
func (a *App) ChooseDirectory() (string, error) {
	a.awaitReady()
	return runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{Title: "Choose a sample folder"})
}
func (a *App) GetLibrary() Library {
	a.awaitReady()
	a.mu.RLock()
	defer a.mu.RUnlock()
	return cloneLibrary(a.library)
}

// ReadAudio accepts only IDs returned by the current scan, never an arbitrary path.
func (a *App) ReadAudio(id string) (string, error) {
	a.awaitReady()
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
	data, err := playbackWAV(path)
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
	samples, rate, channels, err := decodeAudio(path, data)
	if err != nil {
		return Sample{}, err
	}
	if len(samples) == 0 {
		return Sample{}, fmt.Errorf("empty audio")
	}
	f, rms, peak, brightness, zcr := describe(samples, rate)
	id := sha256.Sum256([]byte(path))
	digest := sha256.Sum256(data)
	landmarks, err := fingerprint.Fingerprint(samples, rate)
	status := "indexed"
	if err != nil {
		status = "unsupported: " + err.Error()
	} else if len(landmarks) == 0 {
		status = "no landmarks"
	}
	return Sample{ID: fmt.Sprintf("%x", id[:16]), Name: filepath.Base(path), Path: path, Duration: float64(len(samples)) / float64(rate), SampleRate: rate, Channels: channels, RMS: rms, Peak: peak, Brightness: brightness, ZeroCrossingRate: zcr, AnalysisStatus: "analyzed", Fingerprint: fmt.Sprintf("%x", digest), FingerprintStatus: status, Size: info.Size(), ModTime: info.ModTime().UnixNano(), Character: measureSoundCharacter(samples, rate), features: f, landmarks: landmarks, landmarkVersion: currentLandmarkVersion}, nil
}

// FingerprintMatch is an experimental local landmark match. Votes are not a calibrated confidence.
type FingerprintMatch struct {
	SampleID      string  `json:"sampleId"`
	Name          string  `json:"name"`
	OffsetSeconds float64 `json:"offsetSeconds"`
	Votes         int     `json:"votes"`
}

func (a *App) ChooseAudio() (string, error) {
	a.awaitReady()
	return runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{Title: "Choose an audio excerpt", Filters: []runtime.FileFilter{{DisplayName: "Audio", Pattern: "*.wav;*.aif;*.aiff;*.flac;*.mp3;*.m4a;*.ogg"}}})
}

// MatchAudio compares a chosen excerpt against the current library. It never queries an external catalog.
func (a *App) MatchAudio(path string) ([]FingerprintMatch, error) {
	a.awaitReady()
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
		pcm, rate, _, err := decodeAudio(path, data)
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
	return a.matchLandmarks(query)
}
