package project

import (
	"google.golang.org/protobuf/proto"
	"os"
	"path/filepath"
	"testing"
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
