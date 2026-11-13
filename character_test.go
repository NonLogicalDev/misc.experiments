package main

import (
	"bytes"
	"context"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func sineSignal(rate int, seconds float64, frequency float64) []float64 {
	n := int(float64(rate) * seconds)
	x := make([]float64, n)
	for i := range x {
		x[i] = .5 * math.Sin(2*math.Pi*frequency*float64(i)/float64(rate))
	}
	return x
}
func TestSoundCharacterToneNoiseAndSilence(t *testing.T) {
	const rate = 16000
	tone := measureSoundCharacter(sineSignal(rate, .5, 440), rate)
	if tone.PitchHz == nil || math.Abs(*tone.PitchHz-440) > 10 || tone.PitchConfidence == nil || *tone.PitchConfidence < .7 || tone.Periodicity == nil {
		t.Fatalf("tone pitch/periodicity: %+v", tone)
	}
	if tone.SpectralRolloff == nil || *tone.SpectralRolloff < 400 || *tone.SpectralRolloff > 500 {
		t.Fatalf("unexpected tone rolloff: %+v", tone)
	}
	rng := rand.New(rand.NewSource(7))
	noise := make([]float64, rate/2)
	for i := range noise {
		noise[i] = (rng.Float64()*2 - 1) * .5
	}
	noisy := measureSoundCharacter(noise, rate)
	if noisy.PitchHz != nil {
		t.Fatalf("noise received a pitch: %+v", noisy)
	}
	if tone.SpectralFlatness == nil || noisy.SpectralFlatness == nil || *noisy.SpectralFlatness <= *tone.SpectralFlatness {
		t.Fatalf("flatness tone=%v noise=%v", tone.SpectralFlatness, noisy.SpectralFlatness)
	}
	silent := measureSoundCharacter(make([]float64, rate), rate)
	if silent.PitchHz != nil || silent.CrestFactor != nil || silent.SpectralFlatness != nil || silent.AttackMs != nil {
		t.Fatalf("silence has invented features: %+v", silent)
	}
	short := measureSoundCharacter(sineSignal(rate, .03, 440), rate)
	if short.PitchHz != nil || short.Periodicity != nil {
		t.Fatalf("short signal has pitch: %+v", short)
	}
}
func TestAttackAndSpectralFlux(t *testing.T) {
	const rate = 16000
	fast := make([]float64, rate/2)
	slow := make([]float64, rate/2)
	for i := range fast {
		carrier := math.Sin(2 * math.Pi * 440 * float64(i) / rate)
		fast[i] = carrier * .5
		slow[i] = carrier * .5 * math.Min(1, float64(i)/float64(rate/5))
	}
	a, b := measureSoundCharacter(fast, rate), measureSoundCharacter(slow, rate)
	if a.AttackMs == nil || b.AttackMs == nil || *a.AttackMs >= *b.AttackMs {
		t.Fatalf("attack fast=%v slow=%v", a.AttackMs, b.AttackMs)
	}
	if a.SpectralFlux == nil || *a.SpectralFlux < 0 || *a.SpectralFlux > 1 {
		t.Fatalf("flux: %+v", a)
	}
}
func TestCharacterMigrationPreservesLearnedData(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "sounds")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "tone.wav")
	original := toneWAV(440)
	if err := os.WriteFile(path, original, 0600); err != nil {
		t.Fatal(err)
	}
	store := filepath.Join(tmp, "catalog.json")
	a := newAppWithStore(store)
	if _, err := a.ScanDirectory(root); err != nil {
		t.Fatal(err)
	}
	a.mu.Lock()
	a.library.Samples[0].Character = nil
	a.library.Samples[0].embedding = []float64{.4, .6}
	a.library.Samples[0].embeddingVersion = "model"
	a.library.Samples[0].X = .23
	a.library.Samples[0].Y = .71
	a.library.Projection = "learned"
	beforeLandmarks := a.library.Samples[0].landmarkCount
	beforeBlob := testLandmarkBlob(t, store, a.library.Samples[0].ID)
	if err := a.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	a.mu.Unlock()
	reopened := newAppWithStore(store)
	reopened.autoLearn = true
	reopened.startup(context.Background())
	deadline := time.Now().Add(10 * time.Second)
	for reopened.GetScanStatus().Running && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if reopened.GetScanStatus().Running || reopened.GetScanStatus().Error != "" {
		t.Fatalf("migration failed: %+v", reopened.GetScanStatus())
	}
	// Descriptor-only migration should not start the costly learned-model job.
	time.Sleep(50 * time.Millisecond)
	if state := reopened.GetLearnedStatus().State; state == "running" || state == "error" || state == "complete" {
		t.Fatalf("migration started learned analysis: %q", state)
	}
	got := newAppWithStore(store).GetLibrary()
	if len(got.Samples) != 1 {
		t.Fatal("lost sample")
	}
	sample := got.Samples[0]
	if sample.Character == nil || sample.Character.Version != soundCharacterVersion || sample.Character.PitchHz == nil {
		t.Fatalf("missing migrated measurements: %+v", sample.Character)
	}
	if sample.embeddingVersion != "model" || len(sample.embedding) != 2 || sample.landmarkCount != beforeLandmarks || !bytes.Equal(testLandmarkBlob(t, store, sample.ID), beforeBlob) || sample.X != .23 || sample.Y != .71 || got.Projection != "learned" {
		t.Fatalf("migration changed saved analysis: %+v", sample)
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(original, after) {
		t.Fatal("migration changed source")
	}
}

func TestCharacterMigrationDetectsContentChangeDespiteSameMetadata(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "sounds")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "tone.wav")
	original := toneWAV(440)
	if err := os.WriteFile(path, original, 0600); err != nil {
		t.Fatal(err)
	}
	store := filepath.Join(tmp, "catalog.json")
	a := newAppWithStore(store)
	if _, err := a.ScanDirectory(root); err != nil {
		t.Fatal(err)
	}
	a.mu.Lock()
	a.library.Samples[0].Character = nil
	a.library.Samples[0].embedding = []float64{1, 0}
	a.library.Samples[0].embeddingVersion = "model"
	if err := a.saveLibraryLocked(); err != nil {
		t.Fatal(err)
	}
	a.mu.Unlock()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	replacement := toneWAV(880)
	if len(replacement) != len(original) {
		t.Fatal("fixture size")
	}
	if err := os.WriteFile(path, replacement, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	reopened := newAppWithStore(store)
	if _, err := reopened.ScanDirectory(root); err != nil {
		t.Fatal(err)
	}
	got := reopened.GetLibrary().Samples[0]
	if got.Character == nil || got.Character.PitchHz == nil || math.Abs(*got.Character.PitchHz-880) > 25 {
		t.Fatalf("replacement not measured: %+v", got.Character)
	}
	if len(got.embedding) != 0 || got.embeddingVersion != "" {
		t.Fatal("stale embedding retained for changed bytes")
	}
}
