package main

import (
	"bytes"
	"encoding/base64"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func toneWAV(freq float64) []byte {
	const rate = 16000
	values := make([]int16, rate/2)
	for i := range values {
		values[i] = int16(16000 * math.Sin(2*math.Pi*freq*float64(i)/rate))
	}
	return wav16(values, rate, 1)
}
func TestCatalogPersistsRootsAndIncrementalChanges(t *testing.T) {
	tmp := t.TempDir()
	root1 := filepath.Join(tmp, "one")
	root2 := filepath.Join(tmp, "two")
	if err := os.Mkdir(root1, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(root2, 0700); err != nil {
		t.Fatal(err)
	}
	aPath := filepath.Join(root1, "a.wav")
	bPath := filepath.Join(root2, "b.wav")
	original := toneWAV(250)
	if err := os.WriteFile(aPath, original, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bPath, toneWAV(700), 0600); err != nil {
		t.Fatal(err)
	}
	store := filepath.Join(tmp, "state", "catalog.json")
	a := newAppWithStore(store)
	if _, err := a.ScanDirectory(root1); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ScanDirectory(root2); err != nil {
		t.Fatal(err)
	}
	lib := a.GetLibrary()
	if len(lib.Roots) != 2 || len(lib.Samples) != 2 {
		t.Fatalf("unexpected library: %+v", lib)
	}
	a.mu.Lock()
	a.library.Samples[0].embedding = []float64{0.5, 0.7}
	a.library.Samples[0].embeddingVersion = "test-model"
	if err := a.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	a.mu.Unlock()
	reopened := newAppWithStore(store)
	persisted := reopened.GetLibrary()
	if len(persisted.Roots) != 2 || len(persisted.Samples) != 2 || persisted.Samples[0].embeddingVersion != "test-model" || persisted.Samples[0].landmarkCount == 0 || persisted.Samples[0].landmarks != nil {
		t.Fatalf("catalog did not restore vectors or fingerprints: %+v", persisted)
	}
	if _, err := reopened.ScanDirectory(root1); err != nil {
		t.Fatal(err)
	}
	if got := reopened.GetLibrary().Samples[0].embeddingVersion; got != "test-model" {
		t.Fatalf("unchanged audio lost cached embedding: %q", got)
	}
	changed := toneWAV(1200)
	if err := os.WriteFile(aPath, changed, 0600); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(time.Second)
	if err := os.Chtimes(aPath, future, future); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(bPath); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.ScanDirectory(root1); err != nil {
		t.Fatal(err)
	}
	got := reopened.GetLibrary()
	if len(got.Samples) != 1 || got.Samples[0].embeddingVersion != "" {
		t.Fatalf("changed or removed source not reflected: %+v", got)
	}
	raw, err := os.ReadFile(aPath)
	if err != nil || !bytes.Equal(raw, changed) {
		t.Fatal("source audio changed during scan")
	}
	if _, err := reopened.RemoveRoot(root1); err != nil {
		t.Fatal(err)
	}
	if got := newAppWithStore(store).GetLibrary(); len(got.Roots) != 1 || len(got.Samples) != 0 {
		t.Fatalf("removed folder not persisted: %+v", got)
	}
}
func TestCommonFormatsAndPlayback(t *testing.T) {
	ffmpeg, err := externalTool("ffmpeg")
	if err != nil {
		t.Skip(err)
	}
	tmp := t.TempDir()
	wav := filepath.Join(tmp, "tone.wav")
	if err := os.WriteFile(wav, toneWAV(400), 0600); err != nil {
		t.Fatal(err)
	}
	for _, ext := range []string{"aiff", "flac", "mp3"} {
		path := filepath.Join(tmp, "tone."+ext)
		if b, err := exec.Command(ffmpeg, "-v", "error", "-y", "-i", wav, path).CombinedOutput(); err != nil {
			t.Fatalf("encode %s: %v %s", ext, err, b)
		}
		before, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		s, err := analyzeFile(path)
		if err != nil || s.SampleRate != 16000 || s.Duration < 0.45 || s.Duration > 0.6 {
			t.Fatalf("analyze %s: %+v %v", ext, s, err)
		}
		a := newAppWithStore(filepath.Join(tmp, "state-"+ext, "catalog.json"))
		a.library.Samples = []Sample{s}
		url, err := a.ReadAudio(s.ID)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(url, "data:audio/wav;base64,") {
			t.Fatalf("unexpected audio MIME: %s", url[:30])
		}
		data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(url, "data:audio/wav;base64,"))
		if err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := decodeWAV(data); err != nil {
			t.Fatalf("playback %s: %v", ext, err)
		}
		after, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(before, after) {
			t.Fatalf("source %s modified", ext)
		}
	}
}

func TestCorruptCatalogCannotBeOverwritten(t *testing.T) {
	tmp := t.TempDir()
	store := filepath.Join(tmp, "catalog.json")
	original := []byte("{broken catalog")
	if err := os.WriteFile(store, original, 0600); err != nil {
		t.Fatal(err)
	}
	a := newAppWithStore(store)
	if len(a.GetLibrary().Errors) == 0 {
		t.Fatal("corruption was not reported")
	}
	root := filepath.Join(tmp, "samples")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "sound.wav"), toneWAV(300), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ScanDirectory(root); err == nil {
		t.Fatal("scan accepted while existing catalog could not be loaded")
	}
	a.mu.Lock()
	err := a.saveLibraryLocked()
	a.mu.Unlock()
	if err == nil {
		t.Fatal("save accepted while existing catalog could not be loaded")
	}
	after, err := os.ReadFile(store)
	if err != nil || !bytes.Equal(after, original) {
		t.Fatalf("corrupt catalog was changed: %v", err)
	}
}
