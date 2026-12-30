package project

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

func TestMixedArtifactLocations(t *testing.T) {
	source, root := t.TempDir(), filepath.Join(t.TempDir(), "project")
	const spec = `{"id":"demo","artifacts":[
		{"id":"first","locations":["resource:survey/scan","scan","resource:mirror/scan"]},
		{"id":"last","locations":["scan","resource:survey/scan"]},
		{"id":"missing","locations":["absent","resource:survey/scan"]},
		{"id":"local","locations":["scan"]}
	]}`
	if err := os.WriteFile(filepath.Join(source, "project.proto.json"), []byte(spec), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(source, "scan"), []byte("data"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := Init(source, root); err != nil {
		t.Fatal(err)
	}
	p, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	checkResource := func(id, path string, err error) {
		t.Helper()
		var ref *ResourceLocation
		if path != "" || !errors.As(err, &ref) || ref.ID != id || ref.URI() != "resource:survey/scan" {
			t.Fatalf("%s: expected survey resource, got %q, %v", id, path, err)
		}
	}
	for _, id := range []string{"first", "last", "local"} {
		file, err := Locate(root, p, id)
		if err != nil || filepath.Base(filepath.Dir(file)) != "assets" {
			t.Fatalf("%s: expected local replica, got %q, %v", id, file, err)
		}
		if got, err := AssetPath(root, id); err != nil || got != file {
			t.Fatalf("%s: AssetPath returned %q, %v", id, got, err)
		}
		path, err := PublishedLocation(root, id)
		if id == "local" {
			if err != nil || path != file {
				t.Fatalf("local publication: %q, %v", path, err)
			}
			continue
		}
		checkResource(id, path, err)
		if id == "last" {
			if err := os.Remove(file); err != nil {
				t.Fatal(err)
			}
			path, err = AssetPath(root, id)
			checkResource(id, path, err)
		}
	}
	path, err := AssetPath(root, "missing")
	checkResource("missing", path, err)
	if !slices.Equal(p.Artifacts[2].Locations, []string{"resource:survey/scan"}) {
		t.Fatalf("missing file imported: %v", p.Artifacts[2].Locations)
	}

	// The provider alias must not bypass local import protection or expiry.
	opts := CleanupOptions{Action: "expire", IDs: []string{"first"}, Apply: true}
	if _, err := Cleanup(root, opts); err == nil {
		t.Fatal("expired a local import without explicit permission")
	}
	opts.IncludeImports = true
	report, err := Cleanup(root, opts)
	if err != nil || report.Bytes != 4 || len(report.Artifacts[0].Files) != 1 {
		t.Fatalf("unexpected local impact: %+v, %v", report, err)
	}
	for _, lookup := range []func(string, string) (string, error){AssetPath, PublishedLocation} {
		if _, err := lookup(root, "first"); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("expired alias still readable: %v", err)
		}
	}
	rel := report.Artifacts[0].Files[0]
	opts.Action = "gc"
	if _, err := Cleanup(root, opts); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, rel)); !os.IsNotExist(err) {
		t.Fatalf("local copy survived GC: %v", err)
	}
	p, err = Load(root)
	if err != nil {
		t.Fatal(err)
	}
	history := p.Artifacts[0].Evictions
	if len(history) != 1 || !slices.Equal(history[0].Locations, []string{"resource:survey/scan", rel, "resource:mirror/scan"}) {
		t.Fatalf("lost aliases on eviction: %v", history)
	}
}

func TestInitLogicalResource(t *testing.T) {
	source := t.TempDir()
	for _, location := range []string{
		"resource:survey/raw/path", "resource:survey", "resource:/raw", "resource:survey/.",
		"resource:survey/../escape", "resource:survey//path", "resource:survey/%2e%2e",
		"resource:survey/file?query", "resource:survey/file#fragment", "resource:survey/dir\\file",
		"resource:survey/ctrl\n", "resource:https://example.org/x", "https://example.org/x", "/etc/passwd",
	} {
		root := filepath.Join(t.TempDir(), "project")
		loc, _ := json.Marshal(location)
		spec := `{"id":"test","artifacts":[{"id":"scan","locations":[` + string(loc) + `]}]}`
		if err := os.WriteFile(filepath.Join(source, "project.proto.json"), []byte(spec), 0600); err != nil {
			t.Fatal(err)
		}
		err := Init(source, root)
		if location != "resource:survey/raw/path" {
			if err == nil {
				t.Errorf("accepted invalid location %q", location)
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		p, err := Load(root)
		if err != nil || p.Artifacts[0].Locations[0] != location {
			t.Fatalf("logical location lost: %v, %v", p, err)
		}
		if files, err := os.ReadDir(filepath.Join(root, "assets")); err != nil || len(files) != 0 {
			t.Fatalf("unexpected local snapshots: %v, %v", files, err)
		}
		if _, err := Locate(root, p, "scan"); err == nil {
			t.Fatal("resolved logical resource as a local file")
		}
		for _, action := range []string{"expire", "retain", "expire", "gc"} {
			report, err := Cleanup(root, CleanupOptions{Action: action, Apply: true, IDs: []string{"scan"}})
			if err != nil || report.Bytes != 0 || len(report.Artifacts[0].Files) != 0 {
				t.Fatalf("%s: %+v %v", action, report, err)
			}
		}
		p, err = Load(root)
		if err != nil || p.Artifacts[0].Availability != proto_project_v1.Artifact_EVICTED || p.Artifacts[0].Evictions[0].Locations[0] != location {
			t.Fatalf("lost eviction record: %v %v", p, err)
		}
	}
}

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
