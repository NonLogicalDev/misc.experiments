package main

import (
	"math"
	"sample-space/fingerprint"
	"sort"
)

// Change this when the landmark algorithm changes; the next scan rebuilds stale entries.
const currentLandmarkVersion = "peak-pairs-16k-v2"

type landmarkRef struct {
	sampleID string
	time     int
}

func (a *App) rebuildLandmarkIndexLocked() {
	index := make(map[uint64][]landmarkRef)
	for _, s := range a.library.Samples {
		if s.landmarkVersion != currentLandmarkVersion {
			continue
		}
		counts := map[uint64]int{}
		for _, p := range s.landmarks {
			counts[p.Hash]++
		}
		for _, p := range s.landmarks {
			if counts[p.Hash] <= 200 {
				index[p.Hash] = append(index[p.Hash], landmarkRef{s.ID, p.Time})
			}
		}
	}
	a.landmarkIndex = index
}
func (a *App) matchLandmarks(query []fingerprint.Landmark) []FingerprintMatch {
	a.mu.RLock()
	defer a.mu.RUnlock()
	type key struct {
		id     string
		offset int
	}
	votes := make(map[key]int)
	for _, q := range query {
		refs := a.landmarkIndex[q.Hash]
		if len(refs) > 20000 {
			continue
		}
		seen := make(map[key]bool)
		for _, ref := range refs {
			k := key{ref.sampleID, int(math.Round(float64(ref.time-q.Time) / 2))}
			if !seen[k] {
				votes[k]++
				seen[k] = true
			}
		}
	}
	best := map[string]FingerprintMatch{}
	for k, count := range votes {
		if count > best[k.id].Votes {
			best[k.id] = FingerprintMatch{SampleID: k.id, OffsetSeconds: float64(k.offset) * 0.02, Votes: count}
		}
	}
	results := make([]FingerprintMatch, 0, len(best))
	for _, s := range a.library.Samples {
		if m, ok := best[s.ID]; ok {
			m.Name = s.Name
			results = append(results, m)
		}
	}
	sort.Slice(results, func(i, j int) bool {
		if results[i].Votes == results[j].Votes {
			return results[i].SampleID < results[j].SampleID
		}
		return results[i].Votes > results[j].Votes
	})
	if len(results) > 20 {
		results = results[:20]
	}
	return results
}
