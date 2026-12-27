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

func TestImportPreservesExtensionAndDeduplicatesAcrossNames(t *testing.T) {
	root := legacyProject(t)
	dir := t.TempDir()
	src := filepath.Join(dir, "Record 1.tar.gz")
	other := filepath.Join(dir, "alias.gz")
	for _, file := range []string{src, other} {
		if err := os.WriteFile(file, []byte("hello"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const expected = "2cf24dba5fb0-Record 1.tar.gz"
	occupied := filepath.Join(root, "assets", expected)
	if err := os.WriteFile(occupied, []byte("unrelated"), 0600); err != nil {
		t.Fatal(err)
	}
	id, err := AddAsset(root, src, "application/gzip")
	if err != nil {
		t.Fatal(err)
	}
	path, err := AssetPath(root, id)
	if err != nil || filepath.Base(path) != "2cf24dba5fb0-2-Record 1.tar.gz" {
		t.Fatal(path, err)
	}
	if data, err := os.ReadFile(occupied); err != nil || string(data) != "unrelated" {
		t.Fatal("overwritten collision", err)
	}
	if second, err := AddAsset(root, other, "application/gzip"); err != nil || second != id {
		t.Fatal(second, err)
	}
	if _, err := AddAsset(root, other, "text/plain"); err == nil {
		t.Fatal("accepted metadata mismatch")
	}
	if entries, err := os.ReadDir(filepath.Join(root, "assets")); err != nil || len(entries) != 3 {
		t.Fatal(entries, err)
	}
}
