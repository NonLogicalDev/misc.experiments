package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPipelineRevisionInvalidatesModelKey(t *testing.T) {
	dir := t.TempDir()
	for name, content := range map[string]string{"config.json": "config", "model.safetensors": "weights"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	a, err := learnedModelKey(context.Background(), dir, "revision-one")
	if err != nil {
		t.Fatal(err)
	}
	b, err := learnedModelKey(context.Background(), dir, "revision-two")
	if err != nil {
		t.Fatal(err)
	}
	if a == b {
		t.Fatal("preprocessing change did not invalidate cached embeddings")
	}
}

func TestCancelAnalysisStopsJobAndUnblocksScan(t *testing.T) {
	tmp := t.TempDir()
	analysis := filepath.Join(tmp, "analysis")
	model := filepath.Join(tmp, "model")
	bin := filepath.Join(tmp, "bin")
	marker := filepath.Join(tmp, "started")
	for _, d := range []string{filepath.Join(analysis, "sample_space_analysis"), model, bin} {
		if err := os.MkdirAll(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for name, content := range map[string]string{filepath.Join(analysis, "sample_space_analysis", "__main__.py"): "", filepath.Join(model, "config.json"): "config", filepath.Join(model, "model.safetensors"): "weights", filepath.Join(bin, "uv"): "#!/bin/sh\necho started > \"$SAMPLE_SPACE_TEST_MARKER\"\n/bin/sleep 60 &\nwait\n"} {
		if err := os.WriteFile(name, []byte(content), 0700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin)
	t.Setenv("SAMPLE_SPACE_ANALYSIS_DIR", analysis)
	t.Setenv("SAMPLE_SPACE_MODEL_DIR", model)
	t.Setenv("SAMPLE_SPACE_TEST_MARKER", marker)
	a := newAppWithStore(filepath.Join(tmp, "catalog.json"))
	a.library.Samples = []Sample{{ID: "test", Path: "unused"}}
	if err := a.StartLearnedAnalysis(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(marker); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("job did not start: %+v", a.GetLearnedStatus())
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := a.CancelAnalysis(); err != nil {
		t.Fatal(err)
	}
	deadline = time.Now().Add(5 * time.Second)
	for {
		state := a.GetLearnedStatus()
		if state.State == "cancelled" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("cancellation hung: %+v", state)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := a.reserveScan(); err != nil {
		t.Fatalf("cancelled analysis did not unblock scan: %v", err)
	}
	a.mu.Lock()
	a.scan.Running = false
	a.mu.Unlock()
	if got := a.GetLibrary(); len(got.Samples) != 1 || len(got.Samples[0].embedding) != 0 {
		t.Fatal("cancelled job changed catalog")
	}
}

func TestFailedSaveRollsBackCatalogChanges(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "samples")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "one.wav")
	if err := os.WriteFile(path, toneWAV(200), 0600); err != nil {
		t.Fatal(err)
	}
	a := newAppWithStore(filepath.Join(tmp, "catalog.json"))
	if _, err := a.ScanDirectory(root); err != nil {
		t.Fatal(err)
	}
	before := a.GetLibrary()
	bad := filepath.Join(tmp, "not-a-directory")
	if err := os.WriteFile(bad, []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	a.storePath = filepath.Join(bad, "catalog.json")
	if err := os.WriteFile(filepath.Join(root, "two.wav"), toneWAV(300), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ScanDirectory(root); err == nil || !strings.Contains(err.Error(), "saving library") {
		t.Fatalf("wanted save failure, got %v", err)
	}
	if got := a.GetLibrary(); len(got.Samples) != len(before.Samples) || len(got.Roots) != len(before.Roots) {
		t.Fatal("failed scan save changed live library")
	}
	if _, err := a.RemoveRoot(root); err == nil {
		t.Fatal("wanted remove save failure")
	}
	if got := a.GetLibrary(); len(got.Samples) != len(before.Samples) || len(got.Roots) != len(before.Roots) {
		t.Fatal("failed removal save changed live library")
	}
}
