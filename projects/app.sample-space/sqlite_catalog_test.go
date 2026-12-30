package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"testing"
	"time"

	"sample-space/fingerprint"
)

func loadTestLandmarks(t *testing.T, path, id string) []fingerprint.Landmark {
	t.Helper()
	db, err := openCatalog(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var data []byte
	if err = db.QueryRow(`SELECT data FROM landmarks WHERE sample_id=?`, id).Scan(&data); err != nil {
		t.Fatal(err)
	}
	result, err := blobLandmarks(data)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func TestSQLiteMigratesLegacyWithoutTouchingOriginal(t *testing.T) {
	dir := t.TempDir()
	legacy := filepath.Join(dir, "catalog.json")
	dbPath := filepath.Join(dir, "catalog.sqlite")
	entries := []storedSample{{Sample: Sample{ID: "a", Path: "/pack/a.wav", Name: "a", Fingerprint: "hash", X: .2, Y: .7}, Features: []float64{.25, .75}, Embedding: []float64{.1, .2}, EmbeddingVersion: "model", Landmarks: []fingerprint.Landmark{{Hash: 42, Time: 17}}, LandmarkVersion: "landmarks"}}
	old := storedLibrary{Version: 1, Library: Library{Roots: []string{"/pack"}, Projection: "CLAP embeddings projected with UMAP"}, Samples: entries}
	raw, err := json.Marshal(old)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(legacy, raw, 0600); err != nil {
		t.Fatal(err)
	}
	a := newAppWithStore(dbPath)
	if a.storeLoadError != "" {
		t.Fatal(a.storeLoadError)
	}
	if len(a.library.Samples) != 1 {
		t.Fatal("missing migrated sample")
	}
	got := a.library.Samples[0]
	want := entries[0]
	if got.ID != want.Sample.ID || got.X != want.Sample.X || got.Y != want.Sample.Y || !reflect.DeepEqual(got.features, want.Features) || !reflect.DeepEqual(got.embedding, want.Embedding) || !slices.Equal(loadTestLandmarks(t, dbPath, got.ID), want.Landmarks) || got.embeddingVersion != want.EmbeddingVersion || got.landmarkVersion != want.LandmarkVersion {
		t.Fatalf("migration changed sample: %+v", got)
	}
	if !reflect.DeepEqual(a.library.Roots, old.Library.Roots) || a.library.Projection != old.Library.Projection {
		t.Fatal("library metadata changed")
	}
	after, err := os.ReadFile(legacy)
	if err != nil || !bytes.Equal(after, raw) {
		t.Fatal("legacy JSON changed")
	}
	db, err := openCatalog(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var result string
	if err = db.QueryRow(`PRAGMA integrity_check`).Scan(&result); err != nil || result != "ok" {
		t.Fatalf("integrity: %s %v", result, err)
	}
	// Reopen from SQLite without depending on the original source.
	if err = os.Remove(legacy); err != nil {
		t.Fatal(err)
	}
	reopened := newAppWithStore(dbPath)
	if reopened.storeLoadError != "" || len(reopened.library.Samples) != 1 {
		t.Fatalf("reopen: %s", reopened.storeLoadError)
	}
}
func TestSQLiteFailedMigrationPreservesLegacyAndTarget(t *testing.T) {
	dir := t.TempDir()
	legacy := filepath.Join(dir, "catalog.json")
	target := filepath.Join(dir, "catalog.sqlite")
	raw := []byte("{broken")
	if err := os.WriteFile(legacy, raw, 0600); err != nil {
		t.Fatal(err)
	}
	a := newAppWithStore(target)
	if a.storeLoadError == "" {
		t.Fatal("invalid legacy accepted")
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatalf("partial target left behind: %v", err)
	}
	after, _ := os.ReadFile(legacy)
	if !bytes.Equal(raw, after) {
		t.Fatal("legacy changed")
	}
	old, _ := json.Marshal(storedLibrary{Version: 1, Library: Library{Roots: []string{}}})
	if err := os.WriteFile(legacy, old, 0600); err != nil {
		t.Fatal(err)
	}
	existing := []byte("already here")
	if err := os.WriteFile(target, existing, 0600); err != nil {
		t.Fatal(err)
	}
	if err := migrateJSONCatalog(legacy, target); err == nil {
		t.Fatal("overwrote existing target")
	}
	after, _ = os.ReadFile(target)
	if !bytes.Equal(after, existing) {
		t.Fatal("target changed")
	}
}
func TestSQLiteRejectsStaleConcurrentWriter(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.sqlite")
	first := newAppWithStore(path)
	first.library.Roots = []string{"/one"}
	if err := first.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	a, b := newAppWithStore(path), newAppWithStore(path)
	a.library.Roots = append(a.library.Roots, "/two")
	if err := a.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	b.library.Roots = append(b.library.Roots, "/three")
	if err := b.saveLibraryLocked(); err == nil {
		t.Fatal("stale save accepted")
	}
	got := newAppWithStore(path)
	if !reflect.DeepEqual(got.library.Roots, []string{"/one", "/two"}) {
		t.Fatalf("lost winner: %+v", got.library.Roots)
	}
}
func TestSQLiteDoesNotRewriteUnchangedLandmarks(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.sqlite")
	a := newAppWithStore(path)
	a.library.Samples = []Sample{{ID: "a", Path: "/a.wav", Fingerprint: "hash", landmarkVersion: "v1", landmarks: []fingerprint.Landmark{{Hash: 7, Time: 8}}}}
	if err := a.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	db, err := openCatalog(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE TABLE writes(n INTEGER); INSERT INTO writes VALUES(0); CREATE TRIGGER landmark_update AFTER UPDATE ON landmarks BEGIN UPDATE writes SET n=n+1; END`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	a.library.Samples[0].embedding = []float64{.1, .2}
	a.library.Samples[0].embeddingVersion = "v1"
	if err := a.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	db, err = openCatalog(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var writes int
	if err = db.QueryRow(`SELECT n FROM writes`).Scan(&writes); err != nil || writes != 0 {
		t.Fatalf("unchanged landmarks rewritten %d: %v", writes, err)
	}
}
func TestBatchAndOverlappingRoots(t *testing.T) {
	dir := t.TempDir()
	parent := filepath.Join(dir, "pack")
	nested := filepath.Join(parent, "sub")
	if err := os.MkdirAll(nested, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nested, "a.wav"), toneWAV(300), 0600); err != nil {
		t.Fatal(err)
	}
	a := newAppWithStore(filepath.Join(dir, "catalog.sqlite"))
	if err := a.reserveScan(); err != nil {
		t.Fatal(err)
	}
	a.runScanWithMode([]string{parent, nested, parent}, false)
	lib := a.GetLibrary()
	if len(lib.Roots) != 2 || len(lib.Samples) != 1 {
		t.Fatalf("overlap: %d roots %d samples", len(lib.Roots), len(lib.Samples))
	}
	if _, err := a.RemoveRoot(parent); err != nil {
		t.Fatal(err)
	}
	lib = a.GetLibrary()
	sort.Strings(lib.Roots)
	if len(lib.Roots) != 1 || lib.Roots[0] != nested || len(lib.Samples) != 1 {
		t.Fatal("removing parent removed nested sample")
	}
	if err := a.StartScanDirectories([]string{nested, filepath.Join(dir, "missing")}); err == nil {
		t.Fatal("accepted partially invalid batch")
	}
	if len(a.GetLibrary().Roots) != 1 {
		t.Fatal("invalid batch changed roots")
	}
}

// This opt-in test only reads a user-supplied catalog and migrates a temporary
// copy. It never opens the user's catalog for writing.
func TestRealCatalogMigration(t *testing.T) {
	source := os.Getenv("SAMPLE_SPACE_REAL_CATALOG")
	if source == "" {
		t.Skip("set SAMPLE_SPACE_REAL_CATALOG to a read-only legacy catalog")
	}
	raw, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	var old storedLibrary
	if err = json.Unmarshal(raw, &old); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	legacy := filepath.Join(dir, "catalog.json")
	if err = os.WriteFile(legacy, raw, 0600); err != nil {
		t.Fatal(err)
	}
	a := newAppWithStore(filepath.Join(dir, "catalog.sqlite"))
	if a.storeLoadError != "" {
		t.Fatal(a.storeLoadError)
	}
	if len(a.library.Samples) != len(old.Samples) {
		t.Fatal("sample count changed")
	}
	info, err := os.Stat(filepath.Join(dir, "catalog.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("legacy JSON %d bytes; SQLite %d bytes; samples %d", len(raw), info.Size(), len(a.library.Samples))
	byID := map[string]Sample{}
	for _, s := range a.library.Samples {
		byID[s.ID] = s
	}
	for _, entry := range old.Samples {
		s, ok := byID[entry.Sample.ID]
		if !ok || s.X != entry.Sample.X || s.Y != entry.Sample.Y || s.Fingerprint != entry.Sample.Fingerprint || !slices.Equal(s.embedding, entry.Embedding) || !slices.Equal(loadTestLandmarks(t, filepath.Join(dir, "catalog.sqlite"), s.ID), entry.Landmarks) || s.embeddingVersion != entry.EmbeddingVersion || s.landmarkVersion != entry.LandmarkVersion {
			t.Fatalf("sample %q changed", entry.Sample.Name)
		}
	}
	after, err := os.ReadFile(source)
	if err != nil || !bytes.Equal(raw, after) {
		t.Fatal("source catalog changed")
	}
}

func TestEmbeddingCheckpointIsAtomicAndTargeted(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.sqlite")
	a := newAppWithStore(path)
	a.library.Projection = "stable map"
	a.library.Samples = []Sample{{ID: "a", Path: "/a", Fingerprint: "one", X: .1, embedding: []float64{1}, embeddingVersion: "old"}, {ID: "b", Path: "/b", Fingerprint: "two", X: .9, embedding: []float64{2}, embeddingVersion: "old"}}
	if err := a.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	first := a.library.Samples[0]
	first.embedding = []float64{3}
	first.embeddingVersion = "new"
	second := a.library.Samples[1]
	second.Fingerprint = "changed"
	second.embedding = []float64{4}
	second.embeddingVersion = "new"
	if err := a.saveEmbeddingsLocked([]Sample{first, second}); err == nil {
		t.Fatal("accepted stale fingerprint")
	}
	got := newAppWithStore(path)
	if got.storeLoadError != "" {
		t.Fatal(got.storeLoadError)
	}
	if !slices.Equal(got.library.Samples[0].embedding, []float64{1}) || got.library.Projection != "stable map" {
		t.Fatal("failed batch partially committed")
	}
	if err := a.saveEmbeddingsLocked([]Sample{first}); err != nil {
		t.Fatal(err)
	}
	got = newAppWithStore(path)
	if !slices.Equal(got.library.Samples[0].embedding, []float64{3}) || !slices.Equal(got.library.Samples[1].embedding, []float64{2}) || got.library.Samples[0].X != .1 || got.library.Projection != "stable map" {
		t.Fatal("checkpoint changed unrelated data")
	}
}

func BenchmarkSQLiteEmbeddingCheckpoint(b *testing.B) {
	path := filepath.Join(b.TempDir(), "catalog.sqlite")
	a := newAppWithStore(path)
	landmarks := make([]fingerprint.Landmark, 3000)
	for i := range landmarks {
		landmarks[i] = fingerprint.Landmark{Hash: uint64(i * 31), Time: i}
	}
	a.library.Samples = make([]Sample, 1000)
	for i := range a.library.Samples {
		id := fmt.Sprintf("sample-%04d", i)
		a.library.Samples[i] = Sample{ID: id, Path: "/pack/" + id, Fingerprint: id, landmarks: landmarks, landmarkVersion: "v1"}
	}
	if err := a.saveLibraryLocked(); err != nil {
		b.Fatal(err)
	}
	batch := append([]Sample(nil), a.library.Samples[:16]...)
	for i := range batch {
		batch[i].embedding = make([]float64, 512)
		batch[i].embeddingVersion = "v1"
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if err := a.saveEmbeddingsLocked(batch); err != nil {
			b.Fatal(err)
		}
	}
}

func TestNewAppDefersCatalogMigrationUntilRuntimeStartup(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Join(home, "Library", "Application Support", "Sample Space")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(dir, "catalog.json")
	raw := []byte(`{"version":1,"library":{"roots":["/pack"],"projection":"saved"},"samples":[]}`)
	if err := os.WriteFile(legacy, raw, 0600); err != nil {
		t.Fatal(err)
	}
	a := NewApp()
	if _, err := os.Stat(filepath.Join(dir, "catalog.sqlite")); !os.IsNotExist(err) {
		t.Fatalf("constructor touched catalog: %v", err)
	}
	if a.storeLoadError != "" || len(a.library.Roots) != 0 {
		t.Fatal("constructor read catalog")
	}
	a.startup(context.Background())
	if a.storeLoadError != "" || len(a.library.Roots) != 1 || a.library.Projection != "saved" {
		t.Fatalf("runtime load failed: %+v %s", a.library, a.storeLoadError)
	}
	if _, err := os.Stat(filepath.Join(dir, "catalog.sqlite")); err != nil {
		t.Fatalf("runtime migration missing: %v", err)
	}
	after, err := os.ReadFile(legacy)
	if err != nil || !bytes.Equal(raw, after) {
		t.Fatal("legacy source changed")
	}
}

func TestBoundCallsWaitForRuntimeCatalogInitialization(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Join(home, "Library", "Application Support", "Sample Space")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(dir, "catalog.json")
	raw := []byte(`{"version":1,"library":{"roots":["/saved"],"projection":"saved"},"samples":[]}`)
	if err := os.WriteFile(legacy, raw, 0600); err != nil {
		t.Fatal(err)
	}
	a := NewApp()
	library := make(chan Library, 1)
	status := make(chan ScanStatus, 1)
	mutation := make(chan error, 1)
	go func() { library <- a.GetLibrary() }()
	go func() { status <- a.GetScanStatus() }()
	go func() { mutation <- a.StartScanDirectories([]string{filepath.Join(home, "missing")}) }()
	// Wait for calls to reach the gate. No method may expose an empty library,
	// status or mutation result before runtime startup publishes the loaded state.
	select {
	case <-library:
		t.Fatal("library returned before startup")
	case <-status:
		t.Fatal("status returned before startup")
	case <-mutation:
		t.Fatal("mutation returned before startup")
	case <-time.After(40 * time.Millisecond):
	}
	a.startup(context.Background())
	select {
	case got := <-library:
		if got.Projection != "saved" || len(got.Roots) != 1 || got.Roots[0] != "/saved" {
			t.Fatalf("wrong loaded library: %+v", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("library remained blocked")
	}
	select {
	case <-status:
	case <-time.After(3 * time.Second):
		t.Fatal("status remained blocked")
	}
	select {
	case err := <-mutation:
		if err == nil {
			t.Fatal("invalid folder was accepted")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("mutation remained blocked")
	}
}
