package project

import (
	"os"
	"path/filepath"
	"testing"

	"google.golang.org/protobuf/proto"
)

func TestWorkspaceRevision(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	if err := Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	before, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(dir, "layout.proto.json")
	if err := os.WriteFile(name, []byte(`{"id":"layout","revision":"second","content":{"typedConfig":{"@type":"/spheredim.viewer.v1.Workspace","windows":[{"tabs":[{"group":"demo","title":"Field","initial":true}]}]}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := AddWorkspace(root, name); err != nil {
		t.Fatal(err)
	}
	if err := AddWorkspace(root, name); err == nil {
		t.Fatal("duplicate revision accepted")
	}
	after, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Resources) != len(before.Resources)+1 {
		t.Fatal("unexpected resource count")
	}
	after.Resources = after.Resources[:len(before.Resources)]
	if !proto.Equal(after, before) {
		t.Fatal("workspace update changed original project")
	}
}

func TestLoaderGraphRequiresKnownBindings(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	if err := Init("../../examples/photos", root); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "load.proto.json")
	for _, id := range []string{"", "missing", "cameras"} {
		graph := `{"id":"operations","revision":"1","content":{"typedConfig":{"@type":"/spheredim.project.v1.Graph","nodes":[{"id":"load","typedConfig":{"@type":"/spheredim.project.v1.LoaderNode"},"outputs":{"poses":{"artifactId":"` + id + `"}}}]}}}`
		if err := os.WriteFile(path, []byte(graph), 0600); err != nil {
			t.Fatal(err)
		}
		if err := AddGraph(root, path); (err == nil) != (id == "cameras") {
			t.Errorf("artifact %q: %v", id, err)
		}
	}
	if err := AddGraph(root, path); err == nil {
		t.Fatal("duplicate graph accepted")
	}
}
