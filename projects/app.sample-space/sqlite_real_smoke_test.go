package main

import (
	"bytes"
	"crypto/sha256"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Opt in only: read real source files and catalog but write exclusively to
// t.TempDir. Hash before and after to detect any unintended source mutation.
func TestRealPackSQLiteSmoke(t *testing.T) {
	source, root := os.Getenv("SAMPLE_SPACE_REAL_CATALOG"), os.Getenv("SAMPLE_SPACE_REAL_PACK")
	if source == "" || root == "" {
		t.Skip("set both real input paths")
	}
	original, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	before := map[string][32]byte{}
	err = filepath.WalkDir(root, func(path string, e os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if e.IsDir() || !supportedAudio(path) {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		before[path] = sha256.Sum256(b)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	legacy := filepath.Join(dir, "catalog.json")
	if err = os.WriteFile(legacy, original, 0600); err != nil {
		t.Fatal(err)
	}
	a := newAppWithStore(filepath.Join(dir, "catalog.sqlite"))
	if a.storeLoadError != "" {
		t.Fatal(a.storeLoadError)
	}
	old := map[string]Sample{}
	for _, s := range a.library.Samples {
		old[s.ID] = s
	}
	start := time.Now()
	lib, err := a.ScanDirectory(root)
	if err != nil {
		t.Fatal(err)
	}
	elapsed := time.Since(start)
	if len(lib.Samples) != len(old)+len(before) {
		t.Fatalf("expected %d old + %d new, got %d", len(old), len(before), len(lib.Samples))
	}
	for _, s := range lib.Samples {
		if previous, ok := old[s.ID]; ok {
			if !bytes.Equal(floatsBlob(s.embedding), floatsBlob(previous.embedding)) || s.embeddingVersion != previous.embeddingVersion || s.landmarkCount != previous.landmarkCount {
				t.Fatalf("old record changed: %s", s.Name)
			}
		}
	}
	for path, expected := range before {
		data, e := os.ReadFile(path)
		if e != nil || sha256.Sum256(data) != expected {
			t.Fatalf("source changed: %s: %v", path, e)
		}
	}
	after, err := os.ReadFile(source)
	if err != nil || !bytes.Equal(original, after) {
		t.Fatal("source catalog changed")
	}
	a2 := newAppWithStore(filepath.Join(dir, "catalog.sqlite"))
	if a2.storeLoadError != "" || len(a2.library.Samples) != len(lib.Samples) {
		t.Fatalf("restart: %s", a2.storeLoadError)
	}
	info, err := os.Stat(filepath.Join(dir, "catalog.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%d old + %d new = %d samples; scan %s; SQLite %d bytes; map=%s", len(old), len(before), len(lib.Samples), elapsed, info.Size(), lib.Projection)
}
