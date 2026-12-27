package project

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAddAssetSnapshotsBytes(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	if err := Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "poses.json")
	if err := os.WriteFile(file, []byte("[]"), 0600); err != nil {
		t.Fatal(err)
	}
	id, err := AddAsset(root, file, "application/json")
	if err != nil {
		t.Fatal(err)
	}
	if again, err := AddAsset(root, file, "application/json"); err != nil || again != id {
		t.Fatal("identical import", again, err)
	}
	if err := os.WriteFile(file, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	name, err := AssetPath(root, id)
	if err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(name); err != nil || string(data) != "[]" {
		t.Fatal("snapshot changed", err)
	}
}
