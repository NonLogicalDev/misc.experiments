package project

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

func legacyProject(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "assets"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "assets", "raw"), []byte("capture"), 0600); err != nil {
		t.Fatal(err)
	}
	p := &proto_project_v1.Project{
		Id:          "scan",
		Artifacts:   []*proto_project_v1.Artifact{{Id: "raw", Locations: []string{"assets/raw"}}},
		Checkpoints: []*proto_project_v1.Checkpoint{{Id: "source", Outputs: map[string]string{"recording": "raw"}}},
	}
	if err := createStore(root, p); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestRenameAssets(t *testing.T) {
	root := legacyProject(t)
	names := map[string]string{"raw": "Walk 1.insv"}
	old := filepath.Join(root, "assets/raw")
	original, err := os.Stat(old)
	if err != nil {
		t.Fatal(err)
	}
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte("capture")))
	target := "assets/" + hash[:12] + "-Walk 1.insv"
	receipt := &proto_compute_v1.Receipt{
		State:  &proto_compute_v1.AttemptState{Origin: &proto_project_v1.Origin{AttemptId: "fit"}},
		Inputs: map[string]string{"video": "raw"},
	}
	if err := SaveReceipt(filepath.Join(root, "attempts/fit"), receipt); err != nil {
		t.Fatal(err)
	}
	before, err := Attempts(root)
	if err != nil {
		t.Fatal(err)
	}
	manifest := storedManifest(t, root)
	plan, err := RenameAssets(root, names, false)
	if err != nil || len(plan) != 1 || plan[0].To != target {
		t.Fatalf("plan %v, %v", plan, err)
	}
	if _, err := os.Stat(filepath.Join(root, target)); !os.IsNotExist(err) || !bytes.Equal(manifest, storedManifest(t, root)) {
		t.Fatal("preview mutated project")
	}
	if _, err := RenameAssets(root, names, true); err != nil {
		t.Fatal(err)
	}
	p, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	asset := p.Artifacts[0]
	if asset.Locations[0] != target || asset.Digest != "sha256:"+hash || p.Checkpoints[0].Outputs["recording"] != "raw" {
		t.Fatalf("unexpected project %v", p)
	}
	current, err := os.Stat(filepath.Join(root, target))
	if err != nil || !os.SameFile(original, current) {
		t.Fatal("snapshot was copied", err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("obsolete link remains")
	}
	after, err := Attempts(root)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("receipt changed", err)
	}
	if changes, err := RenameAssets(root, names, true); err != nil || len(changes) != 0 {
		t.Fatal("repeat was not a no-op", err)
	}
}

func TestRenameAssetsRejectsConflicts(t *testing.T) {
	root := legacyProject(t)
	before := storedManifest(t, root)
	for _, names := range []map[string]string{{"absent": "test.zip"}, {"raw": "../test.zip"}, {"raw": ""}} {
		if _, err := RenameAssets(root, names, true); err == nil {
			t.Fatalf("accepted %v", names)
		}
	}
	names := map[string]string{"raw": "scan.zip"}
	plan, err := RenameAssets(root, names, false)
	if err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(root, plan[0].To)
	if err := os.WriteFile(dst, []byte("owned"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := RenameAssets(root, names, true); err == nil {
		t.Fatal("accepted occupied path")
	}
	if data, err := os.ReadFile(dst); err != nil || string(data) != "owned" {
		t.Fatal("clobbered existing file", err)
	}
	if !bytes.Equal(before, storedManifest(t, root)) {
		t.Fatal("project changed")
	}
}

func TestRenameAssetsRollsBackNewLinksOnWriteFailure(t *testing.T) {
	root := legacyProject(t)
	db, err := openDB(root, "rw")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("CREATE TRIGGER reject_update BEFORE UPDATE ON project BEGIN SELECT RAISE(ABORT, 'test failure'); END;"); err != nil {
		t.Fatal(err)
	}
	if _, err := RenameAssets(root, map[string]string{"raw": "scan.zip"}, true); err == nil {
		t.Fatal("expected failed write")
	}
	files, err := os.ReadDir(filepath.Join(root, "assets"))
	if err != nil || len(files) != 1 || files[0].Name() != "raw" {
		t.Fatalf("unexpected assets %v, %v", files, err)
	}
	if _, err := AssetPath(root, "raw"); err != nil {
		t.Fatal(err)
	}
}
