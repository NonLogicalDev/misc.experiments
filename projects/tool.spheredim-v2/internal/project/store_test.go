package project

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

func TestResolveConfinesFilesToProject(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "project")
	if err := os.MkdirAll(filepath.Join(root, "assets"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"outside", "project/assets/inside"} {
		if err := os.WriteFile(filepath.Join(base, file), []byte(file), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, rel := range []string{
		"../outside", "assets/../../outside", filepath.Join(base, "outside"),
		"assets/../assets/inside", "assets", ".", "assets/missing",
	} {
		if _, err := resolve(root, rel); err == nil {
			t.Errorf("resolved unsafe or unavailable file %q", rel)
		}
	}

	// A missing replica should not hide another available local copy.
	p := &proto_project_v1.Project{Artifacts: []*proto_project_v1.Artifact{
		{Id: "cloud", Locations: []string{"assets/missing", "assets/inside"}},
	}}
	path, err := Locate(root, p, "cloud")
	if err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "project/assets/inside" {
		t.Fatalf("wrong local copy %q: %v", path, err)
	}

	t.Run("escaping symlinks", func(t *testing.T) {
		for name, target := range map[string]string{"linked-file": "../outside", "linked-dir": ".."} {
			if err := os.Symlink(target, filepath.Join(root, name)); err != nil {
				t.Skipf("symlinks unavailable: %v", err)
			}
		}
		for _, rel := range []string{"linked-file", "linked-dir/outside"} {
			if _, err := resolve(root, rel); err == nil {
				t.Errorf("followed escaping symlink %q", rel)
			}
		}
	})
}

func TestFailedPublicationPreservesPreviousSnapshot(t *testing.T) {
	root := t.TempDir()
	initial := &proto_project_v1.Project{Id: "test"}
	if err := createStore(root, initial); err != nil {
		t.Fatal(err)
	}
	cp := &proto_project_v1.Checkpoint{Id: "new", Outputs: map[string]string{"cloud": "points"}}
	if err := Publish(root, cp, nil); err == nil {
		t.Fatal("published a missing artifact")
	}
	saved, err := Load(root)
	if err != nil || len(saved.Checkpoints) != 0 {
		t.Fatalf("failed publication changed project: %v, %v", saved, err)
	}
	if err := Publish(root, cp, []*proto_project_v1.Artifact{{Id: "points"}}); err != nil {
		t.Fatalf("could not retry publication: %v", err)
	}
}
