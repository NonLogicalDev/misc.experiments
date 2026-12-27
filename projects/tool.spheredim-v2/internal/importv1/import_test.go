package importv1

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const snapshot = `{
  "sceneId":"test walk","scenes":[{"id":"test walk","label":"Footpath"}],
  "up":[0,-1,0],"trajectory":[1,2,3],"rawTrajectory":[1,2,3,4,5,6],
  "trajectoryFilter":{"cutIndex":1},
  "cameraPoses":[{"timeSeconds":0.125,"sourceFrame":0},{"sourceFrame":9007199254740993}],
  "points":{"vertices":[0,1,2,3,4,5],"colors":[0,0.5,1,0,1,0]}
}`

const scores = `{"runs":["baseline","candidate"],"metrics":["rgb","edge_mse"],"avg":[[0,8],[0,6]]}`

func input(t *testing.T, name, data string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestConvert(t *testing.T) {
	template := filepath.Join("..", "..", "examples", "walk")
	src := input(t, "state.json", snapshot)
	paired := input(t, "scores.json", scores)
	out := filepath.Join(t.TempDir(), "new", "walk")
	if err := Convert(template, src, paired, out); err != nil {
		t.Fatal(err)
	}
	if err := Convert(template, src, paired, out); !errors.Is(err, os.ErrExist) {
		t.Fatalf("expected existing destination error, got %v", err)
	}
	project, err := readObject(filepath.Join(out, "project.proto.json"))
	if err != nil {
		t.Fatal(err)
	}
	cp := first(project["checkpoints"])
	view := first(cp["views"])["typedConfig"].(object)
	if project["id"] != "test-walk" || cp["title"] != "Footpath" || view["up"] != "-Y" {
		t.Fatalf("wrong project metadata: %v", project)
	}
	for file, patterns := range map[string][]string{
		"poses.json": {
			`"positions":[[1,2,3]]`,
			`"rawTrajectory":[1,2,3,4,5,6]`,
			`"sourceFrame":9007199254740993`,
			`"timeSeconds":0.125`,
			`"trajectoryFilter":{"cutIndex":1}`,
		},
		"points.ply":  {"element vertex 2\n", "end_header\n0 1 2 0 128 255\n3 4 5 0 255 0\n"},
		"scores.json": {scores},
		"edge.jq":     {"edge_mse"},
	} {
		data, err := os.ReadFile(filepath.Join(out, file))
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range patterns {
			if !bytes.Contains(data, []byte(want)) {
				t.Errorf("%s missing %q", file, want)
			}
		}
	}
}

func TestRejectMalformedInputs(t *testing.T) {
	for _, tc := range []struct{ old, bad, diagnostic string }{
		{"0.5", "1.2", "color outside"},
		{"0.5", "null", "points.colors"},
		{"1,2,3", "1,2", "trajectory"},
		{"0,8", "0,0", "invalid edge_mse"},
		{"0,6", "0", "invalid edge_mse"},
	} {
		src := input(t, "state.json", strings.Replace(snapshot, tc.old, tc.bad, 1))
		paired := input(t, "scores.json", strings.Replace(scores, tc.old, tc.bad, 1))
		out := filepath.Join(t.TempDir(), "new")
		err := Convert("../../examples/walk", src, paired, out)
		if err == nil || !strings.Contains(err.Error(), tc.diagnostic) {
			t.Errorf("expected %q, got %v", tc.diagnostic, err)
		}
		if _, err := os.Stat(out); !errors.Is(err, os.ErrNotExist) {
			t.Error("created output despite invalid input")
		}
	}
}
