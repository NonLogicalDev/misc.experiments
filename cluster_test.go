package main

import (
	"math"
	"reflect"
	"testing"
)

func clusterSample(id, version string, vector ...float64) Sample {
	return Sample{ID: id, Name: id, embeddingVersion: version, embedding: vector}
}

func TestClusterByCentersFixedAndOrdered(t *testing.T) {
	app := &App{library: Library{Samples: []Sample{
		clusterSample("kick", "v1", 1, 0), clusterSample("snare", "v1", 0, 1),
		clusterSample("near-kick", "v1", .9, .1), clusterSample("near-snare", "v1", .1, .9),
		clusterSample("tie", "v1", 1, 1), clusterSample("duplicate-kick", "v1", 1, 0),
		clusterSample("missing", ""), clusterSample("other-version", "v2", 1, 0),
		clusterSample("other-dimensions", "v1", 1, 0, 0), clusterSample("invalid", "v1", math.NaN(), 1),
	}}}
	got, err := app.ClusterByCenters([]string{"snare", "kick", "duplicate-kick"}, -1)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Centers) != 3 || len(got.Assignments) != 6 || len(got.Unassigned) != 4 {
		t.Fatalf("unexpected result: %+v", got)
	}
	assigned := make(map[string]ClusterAssignment)
	for _, v := range got.Assignments {
		assigned[v.SampleID] = v
	}
	for _, id := range []string{"snare", "kick", "duplicate-kick"} {
		if assigned[id].CenterID != id || assigned[id].Similarity != 1 {
			t.Fatalf("center moved: %+v", assigned[id])
		}
	}
	// Equal vectors resolve by stable center ID, not input order.
	if assigned["near-kick"].CenterID != "duplicate-kick" || assigned["near-snare"].CenterID != "snare" {
		t.Fatalf("wrong nearest: %+v", assigned)
	}
	if assigned["tie"].CenterID != "duplicate-kick" {
		t.Fatalf("unstable tie: %+v", assigned["tie"])
	}
	for i, assignment := range got.Assignments {
		if i == 0 || got.Assignments[i-1].CenterID != assignment.CenterID {
			if assignment.SampleID != assignment.CenterID {
				t.Fatalf("center not first in group: %+v", assignment)
			}
		}
	}
	got2, err := app.ClusterByCenters([]string{"snare", "kick", "duplicate-kick"}, -1)
	if err != nil || !reflect.DeepEqual(got, got2) {
		t.Fatalf("non-deterministic output: %v", err)
	}
	for i := 1; i < len(got.Assignments); i++ {
		a, b := got.Assignments[i-1], got.Assignments[i]
		if a.CenterID == b.CenterID && a.Similarity < b.Similarity {
			t.Fatalf("group not sorted: %+v", got.Assignments)
		}
	}
}

func TestClusterByCentersThresholdAndInvalidInput(t *testing.T) {
	app := &App{library: Library{Samples: []Sample{clusterSample("a", "v", 1, 0), clusterSample("b", "v", 0, 1), clusterSample("empty", "")}}}
	got, err := app.ClusterByCenters([]string{"a"}, .5)
	if err != nil || len(got.Assignments) != 1 || len(got.Unassigned) != 2 || got.Unassigned[0].Reason != "below similarity threshold" {
		t.Fatalf("threshold: %+v %v", got, err)
	}
	for _, tc := range []struct {
		ids    []string
		cutoff float64
	}{
		{nil, -1}, {[]string{"a", "a"}, -1}, {[]string{"not-found"}, -1}, {[]string{"empty"}, -1}, {[]string{"a"}, 2}, {[]string{"a"}, math.NaN()},
	} {
		if _, err := app.ClusterByCenters(tc.ids, tc.cutoff); err == nil {
			t.Fatalf("accepted invalid input: %+v", tc)
		}
	}
	app.library.Samples = append(app.library.Samples, clusterSample("different", "v2", 1, 0))
	if _, err := app.ClusterByCenters([]string{"a", "different"}, -1); err == nil {
		t.Fatal("accepted incompatible centers")
	}
}
