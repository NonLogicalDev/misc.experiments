package main

import (
	"fmt"
	"math"
	"sort"
)

// ClusterByExampleGroups assigns each sample to its most similar example in
// any group. Examples are fixed, and each always belongs to its own group.
// Each group's first example is its identifier in the returned assignments.
func (a *App) ClusterByExampleGroups(groups [][]string, minSimilarity float64) (ClusterResult, error) {
	a.awaitReady()
	result := ClusterResult{Centers: []ClusterCenter{}, Assignments: []ClusterAssignment{}, Unassigned: []UnassignedSample{}}
	if len(groups) == 0 {
		return result, fmt.Errorf("choose at least one group")
	}
	if math.IsNaN(minSimilarity) || math.IsInf(minSimilarity, 0) || minSimilarity < -1 || minSimilarity > 1 {
		return result, fmt.Errorf("minimum similarity must be between -1 and 1")
	}
	a.mu.RLock()
	defer a.mu.RUnlock()
	byID := make(map[string]*Sample, len(a.library.Samples))
	for i := range a.library.Samples {
		s := &a.library.Samples[i]
		byID[s.ID] = s
	}
	type group struct {
		id      string
		vectors [][]float64
	}
	fitted := make([]group, 0, len(groups))
	sourceGroup := map[string]string{}
	version := ""
	dimensions := 0
	for _, ids := range groups {
		if len(ids) == 0 {
			return result, fmt.Errorf("each group needs at least one example")
		}
		g := group{id: ids[0]}
		for _, id := range ids {
			if _, ok := sourceGroup[id]; ok {
				return result, fmt.Errorf("an example can belong to only one group")
			}
			s, ok := byID[id]
			if !ok {
				return result, fmt.Errorf("example sample not found: %s", id)
			}
			v, valid := clusterUnitVector(s.embedding)
			if !valid || s.embeddingVersion == "" {
				return result, fmt.Errorf("example has no valid sound embedding: %s", s.Name)
			}
			if version == "" {
				version, dimensions = s.embeddingVersion, len(v)
			}
			if s.embeddingVersion != version || len(v) != dimensions {
				return result, fmt.Errorf("examples have incompatible sound embeddings")
			}
			sourceGroup[id] = g.id
			g.vectors = append(g.vectors, v)
		}
		result.Centers = append(result.Centers, ClusterCenter{g.id, byID[g.id].Name})
		fitted = append(fitted, g)
	}
	rank := map[string]int{}
	for i, g := range fitted {
		rank[g.id] = i
	}
	for _, s := range a.library.Samples {
		if id, ok := sourceGroup[s.ID]; ok {
			result.Assignments = append(result.Assignments, ClusterAssignment{s.ID, id, 1})
			continue
		}
		reason := ""
		if s.embeddingVersion == "" || len(s.embedding) == 0 {
			reason = "sound embedding unavailable"
		} else if s.embeddingVersion != version || len(s.embedding) != dimensions {
			reason = "incompatible sound embedding"
		}
		if reason != "" {
			result.Unassigned = append(result.Unassigned, UnassignedSample{s.ID, reason})
			continue
		}
		v, valid := clusterUnitVector(s.embedding)
		if !valid {
			result.Unassigned = append(result.Unassigned, UnassignedSample{s.ID, "invalid sound embedding"})
			continue
		}
		bestID, best := "", math.Inf(-1)
		for _, g := range fitted {
			for _, example := range g.vectors {
				dot := 0.0
				for i, x := range v {
					dot += x * example[i]
				}
				dot = math.Max(-1, math.Min(1, dot))
				if dot > best || (dot == best && (bestID == "" || g.id < bestID)) {
					bestID, best = g.id, dot
				}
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
			return rank[x.CenterID] < rank[y.CenterID]
		}
		_, xs := sourceGroup[x.SampleID]
		_, ys := sourceGroup[y.SampleID]
		if xs != ys {
			return xs
		}
		if x.Similarity != y.Similarity {
			return x.Similarity > y.Similarity
		}
		return x.SampleID < y.SampleID
	})
	sort.Slice(result.Unassigned, func(i, j int) bool { return result.Unassigned[i].SampleID < result.Unassigned[j].SampleID })
	return result, nil
}
