package main

import (
	"fmt"
	"math"
	"sort"
)

// Center-based clusters assign samples to user-selected exemplars in the
// original CLAP embedding space. The exemplars themselves never move.
type ClusterCenter struct {
	SampleID string `json:"sampleId"`
	Name     string `json:"name"`
}

type ClusterAssignment struct {
	SampleID   string  `json:"sampleId"`
	CenterID   string  `json:"centerId"`
	Similarity float64 `json:"similarity"`
}

type UnassignedSample struct {
	SampleID string `json:"sampleId"`
	Reason   string `json:"reason"`
}

type ClusterResult struct {
	Centers     []ClusterCenter     `json:"centers"`
	Assignments []ClusterAssignment `json:"assignments"`
	Unassigned  []UnassignedSample  `json:"unassigned"`
}

// clusterUnitVector validates and normalizes without overflowing on large input.
func clusterUnitVector(v []float64) ([]float64, bool) {
	if len(v) == 0 {
		return nil, false
	}
	norm := 0.0
	for _, x := range v {
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return nil, false
		}
		norm = math.Hypot(norm, x)
	}
	if norm == 0 || math.IsInf(norm, 0) {
		return nil, false
	}
	out := make([]float64, len(v))
	for i, x := range v {
		out[i] = x / norm
	}
	return out, true
}

// ClusterByCenters groups by cosine similarity, using the full learned vector.
// minSimilarity is a cutoff in [-1, 1]; -1 assigns every compatible vector.
// The selected exemplars always belong to themselves, including equal vectors.
// This is nearest-exemplar assignment, not moving-centroid K-means.
func (a *App) ClusterByCenters(centerIDs []string, minSimilarity float64) (ClusterResult, error) {
	a.awaitReady()
	empty := ClusterResult{Centers: []ClusterCenter{}, Assignments: []ClusterAssignment{}, Unassigned: []UnassignedSample{}}
	if len(centerIDs) == 0 {
		return empty, fmt.Errorf("choose at least one center")
	}
	if math.IsNaN(minSimilarity) || math.IsInf(minSimilarity, 0) || minSimilarity < -1 || minSimilarity > 1 {
		return empty, fmt.Errorf("minimum similarity must be between -1 and 1")
	}
	a.mu.RLock()
	defer a.mu.RUnlock()
	byID := make(map[string]*Sample, len(a.library.Samples))
	for i := range a.library.Samples {
		s := &a.library.Samples[i]
		byID[s.ID] = s
	}
	type center struct {
		sample *Sample
		vector []float64
	}
	centers := make([]center, 0, len(centerIDs))
	centerSet := make(map[string]bool, len(centerIDs))
	version := ""
	dimensions := 0
	result := empty
	for _, id := range centerIDs {
		if centerSet[id] {
			return empty, fmt.Errorf("duplicate center: %s", id)
		}
		centerSet[id] = true
		s, ok := byID[id]
		if !ok {
			return empty, fmt.Errorf("center sample not found: %s", id)
		}
		v, valid := clusterUnitVector(s.embedding)
		if !valid || s.embeddingVersion == "" {
			return empty, fmt.Errorf("center has no valid sound embedding: %s", s.Name)
		}
		if version == "" {
			version, dimensions = s.embeddingVersion, len(v)
		}
		if s.embeddingVersion != version || len(v) != dimensions {
			return empty, fmt.Errorf("centers have incompatible sound embeddings")
		}
		centers = append(centers, center{s, v})
		result.Centers = append(result.Centers, ClusterCenter{s.ID, s.Name})
	}
	centerRank := make(map[string]int, len(centers))
	for i, c := range centers {
		centerRank[c.sample.ID] = i
	}
	for _, s := range a.library.Samples {
		if centerSet[s.ID] {
			result.Assignments = append(result.Assignments, ClusterAssignment{s.ID, s.ID, 1})
			continue
		}
		if s.embeddingVersion == "" || len(s.embedding) == 0 {
			result.Unassigned = append(result.Unassigned, UnassignedSample{s.ID, "sound embedding unavailable"})
			continue
		}
		if s.embeddingVersion != version || len(s.embedding) != dimensions {
			result.Unassigned = append(result.Unassigned, UnassignedSample{s.ID, "incompatible sound embedding"})
			continue
		}
		v, valid := clusterUnitVector(s.embedding)
		if !valid {
			result.Unassigned = append(result.Unassigned, UnassignedSample{s.ID, "invalid sound embedding"})
			continue
		}
		bestID, best := "", math.Inf(-1)
		for _, c := range centers {
			dot := 0.0
			for i, x := range v {
				dot += x * c.vector[i]
			}
			dot = math.Max(-1, math.Min(1, dot))
			if dot > best || (dot == best && (bestID == "" || c.sample.ID < bestID)) {
				best, bestID = dot, c.sample.ID
			}
		}
		if best < minSimilarity {
			result.Unassigned = append(result.Unassigned, UnassignedSample{s.ID, "below similarity threshold"})
			continue
		}
		result.Assignments = append(result.Assignments, ClusterAssignment{s.ID, bestID, best})
	}
	sort.Slice(result.Assignments, func(i, j int) bool {
		x, y := result.Assignments[i], result.Assignments[j]
		if x.CenterID != y.CenterID {
			return centerRank[x.CenterID] < centerRank[y.CenterID]
		}
		if (x.SampleID == x.CenterID) != (y.SampleID == y.CenterID) {
			return x.SampleID == x.CenterID
		}
		if x.Similarity != y.Similarity {
			return x.Similarity > y.Similarity
		}
		return x.SampleID < y.SampleID
	})
	sort.Slice(result.Unassigned, func(i, j int) bool { return result.Unassigned[i].SampleID < result.Unassigned[j].SampleID })
	return result, nil
}
