package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func sampleForLearnedTest(t *testing.T, dir, name string) Sample {
	t.Helper()
	path := filepath.Join(dir, name+".wav")
	data := []byte(name)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(data)
	return Sample{ID: name, Name: name, Path: path, Fingerprint: fmt.Sprintf("%x", sum[:])}
}
func coord(n float64) *float64 { return &n }
func TestLearnedCatalogPersistsAndNeighborsUseVectors(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "catalog.json")
	a := newAppWithStore(store)
	a.library.Samples = []Sample{sampleForLearnedTest(t, dir, "a"), sampleForLearnedTest(t, dir, "b"), sampleForLearnedTest(t, dir, "c")}
	r := learnedOutput{SchemaVersion: 1}
	r.Provenance.ModelType = "CLAP"
	vectors := [][]float64{{1, 0}, {0.9, 0.1}, {0, 1}}
	for i, s := range a.library.Samples {
		r.Samples = append(r.Samples, learnedSample{ID: s.ID, Fingerprint: s.Fingerprint, Embedding: vectors[i], X: coord(float64(i)), Y: coord(float64(2 - i))})
	}
	if _, err := a.applyLearnedOutput(r, "model-1"); err != nil {
		t.Fatal(err)
	}
	restarted := newAppWithStore(store)
	found, err := restarted.FindSimilar("a", 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 2 || found[0].SampleID != "b" || found[0].Score <= found[1].Score {
		t.Fatalf("unexpected cosine ranking: %+v", found)
	}
	if restarted.library.Projection != "CLAP embeddings projected with UMAP" {
		t.Fatalf("map not persisted: %s", restarted.library.Projection)
	}
	if err := os.WriteFile(a.library.Samples[0].Path, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	before := a.library.Samples[0].X
	if _, err := a.applyLearnedOutput(r, "other-model"); err == nil {
		t.Fatal("accepted a modified source")
	}
	if a.library.Samples[0].X != before || a.library.Samples[0].embeddingVersion != "model-1" {
		t.Fatal("stale result changed catalog")
	}
}
func TestLearnedMissingModelReportsFailureAndDoesNotModifySamples(t *testing.T) {
	dir := t.TempDir()
	a := newAppWithStore(filepath.Join(dir, "catalog.json"))
	a.library.Samples = []Sample{sampleForLearnedTest(t, dir, "a")}
	analysis := filepath.Join(dir, "analysis")
	if err := os.MkdirAll(filepath.Join(analysis, "sample_space_analysis"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(analysis, "sample_space_analysis", "__main__.py"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SAMPLE_SPACE_ANALYSIS_DIR", analysis)
	t.Setenv("SAMPLE_SPACE_MODEL_DIR", filepath.Join(dir, "missing"))
	if err := a.StartLearnedAnalysis(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		s := a.GetLearnedStatus()
		if s.State == "error" {
			if len(a.library.Samples[0].embedding) != 0 {
				t.Fatal("failure wrote an embedding")
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("missing model did not produce an error status")
}

// Opt-in integration test runs the real local model without requiring it in ordinary unit tests.
func TestLocalLearnedJobIntegration(t *testing.T) {
	fixtures := os.Getenv("SAMPLE_SPACE_TEST_FIXTURES")
	if fixtures == "" {
		t.Skip("set SAMPLE_SPACE_TEST_FIXTURES to exercise local CLAP")
	}
	dir := t.TempDir()
	a := newAppWithStore(filepath.Join(dir, "catalog.json"))
	for _, name := range []string{"kick.wav", "rim.wav", "clap.wav"} {
		path := filepath.Join(fixtures, name)
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(data)
		a.library.Samples = append(a.library.Samples, Sample{ID: name, Name: name, Path: path, Fingerprint: fmt.Sprintf("%x", sum[:])})
	}
	if err := a.StartLearnedAnalysis(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Minute)
	for time.Now().Before(deadline) {
		s := a.GetLearnedStatus()
		if s.State == "error" {
			t.Fatal(s.Message)
		}
		if s.State == "complete" {
			if len(s.Errors) > 0 {
				t.Fatalf("file errors: %v", s.Errors)
			}
			b := newAppWithStore(filepath.Join(dir, "catalog.json"))
			matches, err := b.FindSimilar("kick.wav", 10)
			if err != nil || len(matches) != 2 || len(b.library.Samples[0].embedding) != 512 {
				t.Fatalf("restored analysis failed: %v, %+v", err, matches)
			}
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("local analysis did not finish")
}
