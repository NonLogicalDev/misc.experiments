package fingerprint

import (
	"math"
	"testing"
)

// Synthetic changing chords give the matcher an identifiable time sequence.
func signal(rate, seconds, seed int) []float64 {
	out := make([]float64, rate*seconds)
	for i := range out {
		block := i / (rate / 5)
		f1 := float64(180 + ((block*137+seed*67)%90)*20)
		f2 := float64(260 + ((block*71+seed*113)%120)*20)
		time := float64(i) / float64(rate)
		out[i] = 0.5*math.Sin(2*math.Pi*f1*time) + 0.3*math.Sin(2*math.Pi*f2*time)
	}
	return out
}

func TestExcerptFindsOffset(t *testing.T) {
	const rate = 16000
	reference := signal(rate, 8, 1)
	// 1.6 seconds is an integer number of analysis hops at this rate.
	start := rate * 8 / 5
	query := reference[start : start+rate*3]
	a, err := Fingerprint(query, rate)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Fingerprint(reference, rate)
	if err != nil {
		t.Fatal(err)
	}
	if len(a) == 0 || len(b) == 0 {
		t.Fatal("missing landmarks")
	}
	got := Match(a, b)
	if got.Votes < 10 || math.Abs(got.OffsetSeconds-1.6) > 0.04 {
		t.Fatalf("unexpected result: %+v", got)
	}
}

func TestSilenceAndInvalidInput(t *testing.T) {
	p, err := Fingerprint(make([]float64, 32000), 16000)
	if err != nil || len(p) != 0 {
		t.Fatalf("silence: %d landmarks, %v", len(p), err)
	}
	if got := Match(nil, p); got.Votes != 0 {
		t.Fatalf("empty match: %+v", got)
	}
	if _, err = Fingerprint(nil, 0); err == nil {
		t.Fatal("accepted invalid rate")
	}
	if _, err = Fingerprint([]float64{math.NaN()}, 16000); err == nil {
		t.Fatal("accepted NaN")
	}
}

func TestUnrelatedSignalScoresLower(t *testing.T) {
	const rate = 16000
	a, _ := Fingerprint(signal(rate, 5, 1), rate)
	b, _ := Fingerprint(signal(rate, 5, 2), rate)
	same := Match(a, a)
	other := Match(a, b)
	if same.Votes <= other.Votes || same.OffsetSeconds != 0 {
		t.Fatalf("same=%+v other=%+v", same, other)
	}
}

func TestExcerptAcrossSampleRates(t *testing.T) {
	const rate = 48000
	reference := signal(rate, 6, 7)
	query := resample(reference[rate*8/5:rate*8/5+rate*3], rate, 22050)
	a, err := Fingerprint(query, 22050)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Fingerprint(reference, rate)
	if err != nil {
		t.Fatal(err)
	}
	got := Match(a, b)
	if got.Votes < 10 || math.Abs(got.OffsetSeconds-1.6) > 0.04 {
		t.Fatalf("different sample rates failed to match excerpt: %+v", got)
	}
}

func TestExcerptWithLowLevelNoise(t *testing.T) {
	const rate = 16000
	reference := signal(rate, 6, 9)
	query := append([]float64(nil), reference[rate*8/5:rate*8/5+rate*3]...)
	// A deterministic low-level unrelated tone tests modest contamination without
	// making a claim about microphone or noisy-room recognition.
	for i := range query {
		query[i] += 0.015 * math.Sin(2*math.Pi*float64(i)*317/float64(rate))
	}
	a, _ := Fingerprint(query, rate)
	b, _ := Fingerprint(reference, rate)
	got := Match(a, b)
	if got.Votes < 10 || math.Abs(got.OffsetSeconds-1.6) > 0.04 {
		t.Fatalf("noisy excerpt did not match: %+v", got)
	}
}
