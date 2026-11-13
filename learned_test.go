package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestImportAnalysisRejectsMismatchWithoutChangingMap(t *testing.T) {
	dir := t.TempDir()
	// A real app opens the user's catalog; tests must never read or write it.
	a := newAppWithStore(filepath.Join(dir, "catalog.json"))
	names := []string{"a", "b", "c"}
	for _, name := range names {
		path := filepath.Join(dir, name)
		data := []byte(name)
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
		hash := sha256.Sum256(data)
		a.library.Samples = append(a.library.Samples, Sample{ID: name, Path: path, Fingerprint: fmt.Sprintf("%x", hash), X: 0.1})
	}

	contents := `{"schema_version":1,"provenance":{"model_type":"CLAP"},"samples":[{"id":"a","fingerprint":"one","embedding":[1,0],"x":1,"y":3},{"id":"b","fingerprint":"WRONG","embedding":[0,1],"x":2,"y":2},{"id":"c","fingerprint":"three","embedding":[1,1],"x":3,"y":1}]}`
	path := filepath.Join(t.TempDir(), "map.json")
	if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ImportAnalysis(path); err == nil {
		t.Fatal("mismatched file fingerprint accepted")
	}
	if a.library.Samples[0].X != 0.1 {
		t.Fatal("failed import changed map")
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(contents), &out); err != nil {
		t.Fatal(err)
	}
	for i, sample := range out["samples"].([]any) {
		sample.(map[string]any)["fingerprint"] = a.library.Samples[i].Fingerprint
	}
	b, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
	lib, err := a.ImportAnalysis(path)
	if err != nil {
		t.Fatal(err)
	}
	if lib.Samples[0].X != 0 || lib.Samples[2].X != 1 || len(lib.Samples[0].embedding) != 2 {
		t.Fatalf("unexpected imported map: %+v", lib)
	}
}
