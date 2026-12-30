package main_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
)

func TestComposeCheckpoint(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	write := func(name, text string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	invoke := func(ok bool, dest any, args ...string) {
		t.Helper()
		cmd := exec.Command(".local/bin/spheredim", args...)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		if ok != (err == nil) || cmd.ProcessState == nil {
			t.Fatalf("%v: %v\n%s", args, err, &stderr)
		}
		if dest != nil {
			if err := json.Unmarshal(out, dest); err != nil {
				t.Fatalf("%v: %v\n%s", args, err, out)
			}
		}
	}

	// An offline machine serves every file. The viewer renames both upstream
	// ports and binds a shared layout directly across iterations.
	write("project.proto.json", `{
	  "id":"survey",
	  "artifacts":[
	    {"id":"layout","locations":["resource:survey/run/scene.usda"],"mediaType":"model/vnd.usda"},
	    {"id":"first","locations":["resource:survey/run/a.rad"]},
	    {"id":"next","locations":["resource:survey/run/b.rad"]},
	    {"id":"track","locations":["resource:survey/run/poses.json"]},
	    {"id":"unused","locations":["resource:survey/run/debug.bin"]},
	    {"id":"gone","availability":"EVICTED"}
	  ],
	  "checkpoints":[
	    {"id":"fit","outputs":{"a":"first","b":"next","debug":"unused","track":"track","removed":"gone"}},
	    {"id":"capture","outputs":{"track":"track"}}
	  ]
	}`)
	invoke(true, nil, "init", dir, root)
	revision := func(rev, model, camera string) {
		t.Helper()
		graph := fmt.Sprintf(`{
		  "id":"graph","revision":"%s","content":{"typedConfig":{
		    "@type":"/spheredim.project.v1.Graph","nodes":[
		      {"id":"fit","checkpointId":"fit","typedConfig":{"@type":"/spheredim.project.v1.CheckpointNode"}},
		      {"id":"scan","checkpointId":"capture","typedConfig":{"@type":"/spheredim.project.v1.CheckpointNode"}},
		      {"id":"show","title":"Survey scene","typedConfig":{"@type":"/spheredim.project.v1.ViewerNode"},
		       "dependencies":{"scene":{"artifactId":"layout"},
		         "preview":{"upstream":{"nodeId":"fit","port":"%s"}},
		         "poses":{"upstream":{"nodeId":"%s","port":"track"}}},
		       "viewers":[{"name":"Scene","typedConfig":{"@type":"/spheredim.viewer.v1.ModelPanel","format":"usda","port":"scene"}}]}
		    ]
		  }}
		}`, rev, model, camera)
		invoke(true, nil, "add-graph", root, write("graph.proto.json", graph))
	}
	type checkpoint struct {
		ID, Title string
		Composed  bool
		ParentIDs []string
		Outputs   map[string]string
		Origins   []struct {
			Graph             struct{ ID, Revision string }
			NodeID, AttemptID string
		}
	}
	type project struct {
		Artifacts   []map[string]any
		Checkpoints []checkpoint
	}
	var before, after project
	var first, next checkpoint
	revision("1", "a", "scan")
	invoke(true, &before, "inspect", root)
	invoke(true, &first, "compose", root, "graph@1/show", "--id", "review")
	if first.ID != "review" || first.Title != "Survey scene" || !first.Composed ||
		!maps.Equal(first.Outputs, map[string]string{"scene": "layout", "preview": "first", "poses": "track"}) ||
		len(first.ParentIDs) != 2 || !slices.Contains(first.ParentIDs, "capture") || !slices.Contains(first.ParentIDs, "fit") ||
		len(first.Origins) != 1 || first.Origins[0].Graph.ID != "graph" || first.Origins[0].Graph.Revision != "1" ||
		first.Origins[0].NodeID != "show" || first.Origins[0].AttemptID != "" {
		t.Fatalf("incorrect composition: %+v", first)
	}

	revision("2", "b", "fit")
	invoke(false, nil, "compose", root, "graph@2/show", "--id", "review")
	invoke(true, &next, "compose", root, "graph@2/show", "--id", "second", "--title", "Second pass")
	if next.Title != "Second pass" || !slices.Equal(next.ParentIDs, []string{"fit"}) ||
		!maps.Equal(next.Outputs, map[string]string{"scene": "layout", "preview": "next", "poses": "track"}) {
		t.Fatalf("incorrect revised composition: %+v", next)
	}
	revision("3", "removed", "fit")
	invoke(false, nil, "compose", root, "graph@3/show", "--id", "unavailable")
	invoke(true, &after, "inspect", root)
	if !reflect.DeepEqual(before.Artifacts, after.Artifacts) ||
		!reflect.DeepEqual(after.Checkpoints, append(before.Checkpoints, first, next)) {
		t.Fatalf("expected exactly two immutable compositions, got %+v", after)
	}
	var impact struct {
		Artifacts []struct{ Checkpoints []string }
	}
	invoke(true, &impact, "impact", root, "unused")
	if len(impact.Artifacts) != 1 || !slices.Equal(impact.Artifacts[0].Checkpoints, []string{"fit.debug"}) {
		t.Fatalf("composition inherited unrelated outputs: %+v", impact)
	}
	var attempts []any
	invoke(true, &attempts, "attempts", root)
	files, err := os.ReadDir(filepath.Join(root, "assets"))
	if err != nil || len(files) != 0 || len(attempts) != 0 {
		t.Fatalf("expected no copies or attempts: %v %v %v", files, attempts, err)
	}
}
