package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"
)

func vectorForCheckpoint(n float64) []float64 { v := make([]float64, 512); v[0] = n; return v }

// A completed batch must survive restart without changing the visible map.
func TestLearnedBatchSurvivesRestartWithoutChangingMap(t *testing.T) {
	dir := t.TempDir()
	store := filepath.Join(dir, "catalog.json")
	a := newAppWithStore(store)
	s := sampleForLearnedTest(t, dir, "kick")
	s.X, s.Y = .23, .76
	a.library.Samples = []Sample{s}
	a.library.Projection = "prior map"
	if err := a.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	if err := a.saveLearnedBatch(context.Background(), []learnedSample{{ID: s.ID, Fingerprint: s.Fingerprint, Embedding: vectorForCheckpoint(1)}}, "model"); err != nil {
		t.Fatal(err)
	}
	b := newAppWithStore(store)
	if len(b.library.Samples) != 1 || len(b.library.Samples[0].embedding) != 512 || b.library.Samples[0].embeddingVersion != "model" {
		t.Fatalf("checkpoint missing after restart: %+v", b.library)
	}
	if b.library.Samples[0].X != .23 || b.library.Samples[0].Y != .76 || b.library.Projection != "prior map" {
		t.Fatal("incremental checkpoint changed current map")
	}
}

func TestLearnedBatchRejectsChangedFileAndCancellation(t *testing.T) {
	dir := t.TempDir()
	a := newAppWithStore(filepath.Join(dir, "catalog.json"))
	s := sampleForLearnedTest(t, dir, "snare")
	a.library.Samples = []Sample{s}
	batch := []learnedSample{{ID: s.ID, Fingerprint: s.Fingerprint, Embedding: vectorForCheckpoint(1)}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := a.saveLearnedBatch(ctx, batch, "model"); err == nil {
		t.Fatal("cancelled batch accepted")
	}
	if err := os.WriteFile(s.Path, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := a.saveLearnedBatch(context.Background(), batch, "model"); err == nil {
		t.Fatal("changed source accepted")
	}
	if len(a.library.Samples[0].embedding) != 0 {
		t.Fatal("invalid batch changed embedding")
	}
}

func TestLearnedBatchSaveFailureRollsBack(t *testing.T) {
	dir := t.TempDir()
	a := newAppWithStore(filepath.Join(dir, "catalog.json"))
	s := sampleForLearnedTest(t, dir, "clap")
	a.library.Samples = []Sample{s}
	a.storeLoadError = "test storage error"
	batch := []learnedSample{{ID: s.ID, Fingerprint: s.Fingerprint, Embedding: vectorForCheckpoint(1)}}
	if err := a.saveLearnedBatch(context.Background(), batch, "model"); err == nil {
		t.Fatal("save error accepted")
	}
	if len(a.library.Samples[0].embedding) != 0 {
		t.Fatal("failed batch changed memory")
	}
}

func TestPartialAnalysisPreservesExistingMap(t *testing.T) {
	dir := t.TempDir()
	a := newAppWithStore(filepath.Join(dir, "catalog.json"))
	s := sampleForLearnedTest(t, dir, "kick")
	missing := sampleForLearnedTest(t, dir, "snare")
	s.X, s.Y = .25, .75
	a.library.Samples = []Sample{s, missing}
	a.library.Projection = "previous map"
	result := learnedOutput{SchemaVersion: 1}
	result.Provenance.ModelType = "CLAP"
	result.Samples = []learnedSample{{ID: s.ID, Fingerprint: s.Fingerprint, Embedding: []float64{1, 0}}}
	result.Errors = append(result.Errors, struct {
		ID    string `json:"id"`
		Error string `json:"error"`
	}{ID: missing.ID, Error: "unavailable"})
	if _, err := a.applyLearnedOutput(result, "model"); err != nil {
		t.Fatal(err)
	}
	if a.library.Projection != "previous map" || a.library.Samples[0].X != .25 || a.library.Samples[0].Y != .75 {
		t.Fatal(fmt.Sprintf("partial analysis changed map: %+v", a.library))
	}
}

// The fake analysis executable speaks the same progress/checkpoint protocol as
// the Python sidecar, allowing cancellation/restart to be tested without a model.
func TestFakeAnalysisProcess(t *testing.T) {
	if os.Getenv("SAMPLE_SPACE_FAKE_ANALYSIS") != "1" {
		return
	}
	args := os.Args
	input, output := "", ""
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "--input" {
			input = args[i+1]
		}
		if args[i] == "--output" {
			output = args[i+1]
		}
	}
	data, err := os.ReadFile(input)
	if err != nil {
		os.Exit(21)
	}
	var request struct {
		Samples []jobEntry `json:"samples"`
	}
	if json.Unmarshal(data, &request) != nil {
		os.Exit(22)
	}
	result := learnedOutput{SchemaVersion: 1}
	result.Provenance.ModelType = "CLAP"
	fresh := 0
	for i, entry := range request.Samples {
		embedding := entry.Embedding
		if len(embedding) == 0 {
			fresh++
			embedding = vectorForCheckpoint(float64(i + 1))
			event, _ := json.Marshal(learnedSample{ID: entry.ID, Fingerprint: entry.Fingerprint, Embedding: embedding})
			fmt.Fprintln(os.Stderr, "SAMPLE_SPACE_EMBEDDING "+string(event))
		}
		x, y := float64(i), float64(len(request.Samples)-i)
		result.Samples = append(result.Samples, learnedSample{ID: entry.ID, Fingerprint: entry.Fingerprint, Embedding: embedding, X: &x, Y: &y})
		fmt.Fprintf(os.Stderr, "SAMPLE_SPACE_PROGRESS {\"completed\":%d,\"total\":%d}\n", i+1, len(request.Samples))
		if os.Getenv("SAMPLE_SPACE_FAKE_BLOCK") == "1" && i == 15 {
			time.Sleep(30 * time.Second)
		}
	}
	if path := os.Getenv("SAMPLE_SPACE_FAKE_COUNT"); path != "" {
		_ = os.WriteFile(path, []byte(strconv.Itoa(fresh)), 0600)
	}
	encoded, err := json.Marshal(result)
	if err != nil || os.WriteFile(output, encoded, 0600) != nil {
		os.Exit(23)
	}
	os.Exit(0)
}

func TestAnalysisCancellationKeepsCompletedBatchAndResumeReusesIt(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("test helper uses POSIX shell")
	}
	dir := t.TempDir()
	store := filepath.Join(dir, "catalog.sqlite")
	analysis := filepath.Join(dir, "analysis")
	model := filepath.Join(dir, "model")
	bin := filepath.Join(dir, "bin")
	for _, path := range []string{filepath.Join(analysis, "sample_space_analysis"), model, bin} {
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for path, data := range map[string]string{filepath.Join(analysis, "sample_space_analysis", "__main__.py"): "", filepath.Join(model, "config.json"): "config", filepath.Join(model, "model.safetensors"): "weights"} {
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	uv := "#!/bin/sh\nif [ \"$1\" = sync ]; then exit 0; fi\nexec \"$SAMPLE_SPACE_TEST_BINARY\" -test.run=TestFakeAnalysisProcess -- \"$@\"\n"
	if err := os.WriteFile(filepath.Join(bin, "uv"), []byte(uv), 0700); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("SAMPLE_SPACE_TEST_BINARY", exe)
	t.Setenv("SAMPLE_SPACE_FAKE_ANALYSIS", "1")
	t.Setenv("SAMPLE_SPACE_ANALYSIS_DIR", analysis)
	t.Setenv("SAMPLE_SPACE_MODEL_DIR", model)
	a := newAppWithStore(store)
	for i := 0; i < 18; i++ {
		a.library.Samples = append(a.library.Samples, sampleForLearnedTest(t, dir, fmt.Sprintf("sound-%02d", i)))
	}
	a.library.Projection = "old map"
	if err := a.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SAMPLE_SPACE_FAKE_BLOCK", "1")
	if err := a.StartLearnedAnalysis(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if a.GetLearnedStatus().Completed >= 16 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if a.GetLearnedStatus().Completed < 16 {
		t.Fatal("first batch did not finish")
	}
	if err := a.CancelAnalysis(); err != nil {
		t.Fatal(err)
	}
	deadline = time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if a.GetLearnedStatus().State == "cancelled" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if a.GetLearnedStatus().State != "cancelled" {
		t.Fatalf("cancel did not finish: %+v", a.GetLearnedStatus())
	}
	b := newAppWithStore(store)
	cached := 0
	for _, s := range b.library.Samples {
		if len(s.embedding) == 512 {
			cached++
		}
	}
	if cached != 16 || b.library.Projection != "old map" {
		t.Fatalf("restart has %d vectors and map %q", cached, b.library.Projection)
	}
	t.Setenv("SAMPLE_SPACE_FAKE_BLOCK", "0")
	countPath := filepath.Join(dir, "fresh-count")
	t.Setenv("SAMPLE_SPACE_FAKE_COUNT", countPath)
	if err := b.StartLearnedAnalysis(); err != nil {
		t.Fatal(err)
	}
	deadline = time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		state := b.GetLearnedStatus()
		if state.State == "complete" {
			break
		}
		if state.State == "error" {
			t.Fatal(state.Message)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if b.GetLearnedStatus().State != "complete" {
		t.Fatalf("resume did not complete: %+v", b.GetLearnedStatus())
	}
	count, err := os.ReadFile(countPath)
	if err != nil || string(count) != "2" {
		t.Fatalf("fresh vectors = %q, err = %v", count, err)
	}
	c := newAppWithStore(store)
	if c.library.Projection != "CLAP embeddings projected with UMAP" || len(c.library.Samples) != 18 {
		t.Fatalf("final projection not saved: %+v", c.library)
	}
}
