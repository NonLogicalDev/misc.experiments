package main

import (
	"math"
	"testing"
)

func TestClusterByExampleGroups(t *testing.T) {
	app := &App{library: Library{Samples: []Sample{
		clusterSample("a", "v", 1, 0, 0), clusterSample("a2", "v", 0, 1, 0), clusterSample("b", "v", 0, 0, 1),
		clusterSample("near-a2", "v", 0, .9, .1), clusterSample("near-b", "v", 0, .1, .9), clusterSample("missing", ""),
	}}}
	got, err := app.ClusterByExampleGroups([][]string{{"a", "a2"}, {"b"}}, .7)
	if err != nil {
		t.Fatal(err)
	}
	m := map[string]ClusterAssignment{}
	for _, a := range got.Assignments {
		m[a.SampleID] = a
	}
	for id, want := range map[string]string{"a": "a", "a2": "a", "b": "b", "near-a2": "a", "near-b": "b"} {
		if m[id].CenterID != want {
			t.Fatalf("%s assigned %+v want %s", id, m[id], want)
		}
	}
	if len(got.Unassigned) != 1 || got.Unassigned[0].SampleID != "missing" {
		t.Fatalf("unassigned %+v", got.Unassigned)
	}
	// A second example moves near-a2 from b into a's group.
	before, err := app.ClusterByExampleGroups([][]string{{"a"}, {"b"}}, -1)
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range before.Assignments {
		if a.SampleID == "near-a2" && a.CenterID != "b" {
			t.Fatalf("without second example: %+v", a)
		}
	}
}
func TestClusterByExampleGroupsRejectsInvalidExamples(t *testing.T) {
	app := &App{library: Library{Samples: []Sample{clusterSample("a", "v", 1, 0), clusterSample("b", "v", 0, 1), clusterSample("other", "v2", 1, 0)}}}
	for _, tc := range []struct {
		groups [][]string
		cutoff float64
	}{{nil, 0}, {[][]string{{}}, 0}, {[][]string{{"a", "a"}}, 0}, {[][]string{{"a"}, {"a"}}, 0}, {[][]string{{"bad"}}, 0}, {[][]string{{"a", "other"}}, 0}, {[][]string{{"a"}}, math.NaN()}} {
		if _, err := app.ClusterByExampleGroups(tc.groups, tc.cutoff); err == nil {
			t.Fatalf("accepted %+v", tc)
		}
	}
}
