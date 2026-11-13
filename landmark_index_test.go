package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"sample-space/fingerprint"
)

func testLandmarkBlob(t *testing.T, path, id string) []byte {
	t.Helper()
	db, err := openCatalog(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var b []byte
	if err := db.QueryRow(`SELECT data FROM landmarks WHERE sample_id=?`, id).Scan(&b); err != nil {
		t.Fatal(err)
	}
	return b
}

func TestLandmarkSpoolRoundTripAndValidation(t *testing.T) {
	dir := t.TempDir()
	values := []fingerprint.Landmark{{Hash: 3, Time: 12}, {Hash: 1 << 40, Time: 1000}}
	path, err := spoolLandmarks(dir, values)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	want, err := landmarkBlob(values)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("spool mismatch: %v", err)
	}
	if _, err = spoolLandmarks(dir, []fingerprint.Landmark{{Time: -1}}); err == nil {
		t.Fatal("accepted negative time")
	}
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 1 {
		t.Fatalf("partial file was not removed: %v %v", files, err)
	}
}

func TestMatchLandmarksStreamsSavedFingerprints(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.sqlite")
	query := make([]fingerprint.Landmark, 40)
	ref := make([]fingerprint.Landmark, len(query))
	for i := range query {
		query[i] = fingerprint.Landmark{Hash: uint64(i + 1), Time: i * 3}
		ref[i] = fingerprint.Landmark{Hash: uint64(i + 1), Time: i*3 + 150}
	}
	lib := Library{Samples: []Sample{
		{ID: "match", Name: "Match", Path: "/match.wav", Fingerprint: "source-1", landmarks: ref, landmarkVersion: currentLandmarkVersion},
		{ID: "other", Name: "Other", Path: "/other.wav", Fingerprint: "source-2", landmarks: []fingerprint.Landmark{{Hash: 999, Time: 1}}, landmarkVersion: currentLandmarkVersion},
	}}
	if err := installNewCatalog(lib, path); err != nil {
		t.Fatal(err)
	}
	a := newAppWithStore(path)
	if a.storeLoadError != "" {
		t.Fatal(a.storeLoadError)
	}
	for _, sample := range a.library.Samples {
		if sample.landmarks != nil {
			t.Fatal("fingerprints loaded eagerly")
		}
	}
	got, err := a.matchLandmarks(query)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].SampleID != "match" || got[0].Votes != len(query) || got[0].OffsetSeconds != 1.5 {
		t.Fatalf("unexpected match: %+v", got)
	}
	// A fingerprint row from different source bytes must never be treated as a
	// valid match, even if the enclosing database still passes quick_check.
	db, err := openCatalog(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`UPDATE landmarks SET fingerprint='other-source' WHERE sample_id='match'`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if _, err = a.matchLandmarks(query); err == nil {
		t.Fatal("accepted a stale fingerprint")
	}
	db, err = openCatalog(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`UPDATE landmarks SET fingerprint='source-1' WHERE sample_id='match'`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	// A competing instance must not silently return matches from a catalog that
	// no longer corresponds to this app's in-memory snapshot.
	db, err = openCatalog(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`UPDATE catalog SET revision=revision+1 WHERE singleton=1`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if _, err = a.matchLandmarks(query); err == nil {
		t.Fatal("accepted stale catalog")
	}
}

// Late landmarks remain searchable even for long recordings. The library can
// contain several large fingerprints without loading them together at startup.
func TestMatchLateExcerptFromLongSavedFingerprint(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.sqlite")
	const count = 200000
	long := make([]fingerprint.Landmark, count)
	other := make([]fingerprint.Landmark, count)
	for i := range long {
		long[i] = fingerprint.Landmark{Hash: uint64(i + 1), Time: i * 2}
		other[i] = fingerprint.Landmark{Hash: uint64(i + count + 1), Time: i * 2}
	}
	query := make([]fingerprint.Landmark, 100)
	for i := range query {
		query[i] = fingerprint.Landmark{Hash: long[count-100+i].Hash, Time: i * 2}
	}
	lib := Library{Samples: []Sample{
		{ID: "long", Name: "Long", Path: "/long.wav", Fingerprint: "source-1", landmarks: long, landmarkVersion: currentLandmarkVersion},
		{ID: "other", Name: "Other", Path: "/other.wav", Fingerprint: "source-2", landmarks: other, landmarkVersion: currentLandmarkVersion},
	}}
	if err := installNewCatalog(lib, path); err != nil {
		t.Fatal(err)
	}
	a := newAppWithStore(path)
	if a.storeLoadError != "" {
		t.Fatal(a.storeLoadError)
	}
	for _, s := range a.library.Samples {
		if s.landmarks != nil || s.landmarkCount != count {
			t.Fatal("fingerprints were not loaded lazily")
		}
	}
	got, err := a.matchLandmarks(query)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].SampleID != "long" || got[0].Votes != len(query) || got[0].OffsetSeconds != float64((count-100)*2)/100 {
		t.Fatalf("late excerpt not found: %+v", got)
	}
}

func TestScanSpoolFailurePreservesCatalogAndSources(t *testing.T) {
	base := t.TempDir()
	one, two := filepath.Join(base, "one"), filepath.Join(base, "two")
	if err := os.Mkdir(one, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(two, 0700); err != nil {
		t.Fatal(err)
	}
	first, second := filepath.Join(one, "a.wav"), filepath.Join(two, "b.wav")
	audio := toneWAV(440)
	if err := os.WriteFile(first, audio, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(second, audio, 0600); err != nil {
		t.Fatal(err)
	}
	store := filepath.Join(base, "catalog.sqlite")
	a := newAppWithStore(store)
	if _, err := a.ScanDirectory(one); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(store)
	if err != nil {
		t.Fatal(err)
	}
	// The missing temp parent simulates a spool allocation failure before the
	// catalog transaction. Existing library and source files must remain intact.
	t.Setenv("TMPDIR", filepath.Join(base, "missing"))
	if _, err = a.ScanDirectory(two); err == nil {
		t.Fatal("scan succeeded without a spool directory")
	}
	after, err := os.ReadFile(store)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("failed scan changed catalog bytes")
	}
	lib := a.GetLibrary()
	if len(lib.Roots) != 1 || len(lib.Samples) != 1 {
		t.Fatalf("failed scan changed live library: %+v", lib)
	}
	for _, path := range []string{first, second} {
		got, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(got, audio) {
			t.Fatal("failed scan changed source")
		}
	}
}
