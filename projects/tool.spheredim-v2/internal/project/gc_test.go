package project

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	compute "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	viewer "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/viewer/v1"
	"google.golang.org/protobuf/proto"
)

const resultFile = "attempts/fit/outputs/model.rad"

func gcProject(t *testing.T) string {
	t.Helper()
	root := legacyProject(t)
	file := filepath.Join(root, resultFile)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("scan"), 0600); err != nil {
		t.Fatal(err)
	}
	cp := &pb.Checkpoint{Id: "model", Outputs: map[string]string{"preview": "result"}}
	if err := Publish(root, cp, []*pb.Artifact{{Id: "result", Locations: []string{resultFile}}}); err != nil {
		t.Fatal(err)
	}
	if err := Publish(root, &pb.Checkpoint{Id: "later", ParentIds: []string{"model"}}, nil); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestCleanupLifecycle(t *testing.T) {
	root := gcProject(t)
	run := func(action string, apply bool, ids ...string) *CleanupReport {
		t.Helper()
		r, err := Cleanup(root, CleanupOptions{Action: action, Apply: apply, IDs: ids})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	before := storedManifest(t, root)
	r := run("impact", false, "result", "result")
	if len(r.Artifacts) != 1 || r.Bytes != 4 || !slices.Equal(r.Artifacts[0].Checkpoints, []string{"later.preview", "model.preview"}) {
		t.Fatalf("%+v", r)
	}
	run("expire", false, "result")
	if !bytes.Equal(before, storedManifest(t, root)) || len(run("gc", false).Artifacts) != 0 {
		t.Fatal("preview changed state")
	}
	if _, err := Cleanup(root, CleanupOptions{Action: "gc", Apply: true, IDs: []string{"result"}}); err == nil {
		t.Fatal("deleted live result")
	}
	run("expire", true, "result")
	if _, err := AssetPath(root, "result"); !errors.Is(err, ErrUnavailable) {
		t.Fatal(err)
	}
	if run("gc", false).Bytes != 4 {
		t.Fatal("missing expired file")
	}
	run("retain", true, "result")
	if _, err := AssetPath(root, "result"); err != nil {
		t.Fatal(err)
	}
	run("expire", true, "result")
	run("gc", true)
	if _, err := os.Stat(filepath.Join(root, resultFile)); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if _, err := AssetPath(root, "raw"); err != nil {
		t.Fatal(err)
	}
	p, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	a := artifactIndex(p)["result"]
	if a.Availability != pb.Artifact_EVICTED || len(a.Locations) != 0 || a.Digest == "" || len(a.Evictions) != 1 || a.Evictions[0].Locations[0] != resultFile || a.Evictions[0].At == nil || p.Checkpoints[1].Outputs["preview"] != "result" || Validate(p) != nil {
		t.Fatal(p)
	}
	if len(run("gc", true).Artifacts) != 0 {
		t.Fatal("not idempotent")
	}
}

func TestImpactAndRunningConsumer(t *testing.T) {
	root := gcProject(t)
	graph := &pb.Graph{Nodes: []*pb.Node{
		{Id: "saved", CheckpointId: "model", TypedConfig: pack(t, &pb.CheckpointNode{})},
		{Id: "rerun", TypedConfig: pack(t, &pb.CommandNode{}), Dependencies: map[string]*pb.Input{
			"cloud": {Source: &pb.Input_Upstream{Upstream: &pb.OutputRef{NodeId: "saved", Port: "preview"}}},
			"other": {Source: &pb.Input_ArtifactId{ArtifactId: "result"}},
		}},
	}}
	panel := &viewer.Panel{Id: "photo", Inputs: map[string]string{"model": "result"}}
	layout := &viewer.Layout{Item: &viewer.Layout_Panel{Panel: panel}}
	w := &viewer.Workspace{Windows: []*viewer.Window{{Id: "main", Tabs: []*viewer.Tab{{Title: "Scene", Root: layout}}}}}
	if err := updateManifest(root, func(p *pb.Project) error {
		p.Resources = []*pb.Resource{
			{Id: "graph", Revision: "1", Content: &pb.Extension{TypedConfig: pack(t, graph)}},
			{Id: "review", Revision: "1", Content: &pb.Extension{TypedConfig: pack(t, w)}},
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	rec := &compute.Receipt{State: &compute.AttemptState{Origin: &pb.Origin{AttemptId: "job"}, Status: proto.String("running")}, Inputs: map[string]string{"in": "result"}}
	dir := filepath.Join(root, "attempts", "job")
	if err := SaveReceipt(dir, rec); err != nil {
		t.Fatal(err)
	}
	opts := CleanupOptions{Action: "expire", IDs: []string{"result"}, Apply: true}
	r, err := Cleanup(root, opts)
	if err == nil || r == nil {
		t.Fatalf("expected protections: %v", err)
	}
	a := r.Artifacts[0]
	if len(a.Blockers) != 2 || len(a.Attempts) != 1 || len(a.Graphs) != 3 || len(a.Tabs) != 1 || r.Bytes != 0 {
		t.Fatalf("%+v", a)
	}
	if err := updateManifest(root, func(p *pb.Project) error {
		p.Resources = append(p.Resources, &pb.Resource{Id: "review", Revision: "2", Content: &pb.Extension{TypedConfig: pack(t, &viewer.Workspace{})}})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	rec.State.Status = proto.String("complete")
	if err := SaveReceipt(dir, rec); err != nil {
		t.Fatal(err)
	}
	history, _ := Attempts(root)
	if _, err := Cleanup(root, opts); err != nil {
		t.Fatal(err)
	}
	rec.State.Status = proto.String("running")
	if err := SaveReceipt(dir, rec); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("stale plan started: %v", err)
	}
	opts.Action = "gc"
	if _, err := Cleanup(root, opts); err != nil {
		t.Fatal(err)
	}
	after, _ := Attempts(root)
	if !bytes.Equal(history, after) {
		t.Fatal("lost attempt")
	}
}

func TestGCBlocksUnsafeBatch(t *testing.T) {
	for _, bad := range []string{"../outside", "project.sqlite", "attempts/fit/run.log", resultFile, "attempts/fit/outputs/link", "assets/raw"} {
		t.Run(bad, func(t *testing.T) {
			root := gcProject(t)
			if err := os.Symlink("model.rad", filepath.Join(root, "attempts/fit/outputs/link")); err != nil {
				t.Skip(err)
			}
			if err := Publish(root, &pb.Checkpoint{Id: "extra"}, []*pb.Artifact{{Id: "other", Locations: []string{bad}}}); err != nil {
				t.Fatal(err)
			}
			before := storedManifest(t, root)
			_, err := Cleanup(root, CleanupOptions{Action: "expire", IDs: []string{"other", "result"}, Apply: true})
			if err == nil || !bytes.Equal(before, storedManifest(t, root)) {
				t.Fatal("unsafe batch accepted")
			}
		})
	}
}

func TestGCDetectsChangedFilesAndRecoversFromMissingFiles(t *testing.T) {
	root := gcProject(t)
	opts := CleanupOptions{Action: "expire", IDs: []string{"result"}, Apply: true}
	if _, err := Cleanup(root, opts); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, resultFile)
	if err := os.WriteFile(path, []byte("edit"), 0600); err != nil {
		t.Fatal(err)
	}
	opts.Action = "gc"
	if _, err := Cleanup(root, opts); err == nil || !strings.Contains(err.Error(), "changed") {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	r, err := Cleanup(root, opts)
	if err != nil || len(r.Artifacts[0].Missing) != 1 || r.Bytes != 0 {
		t.Fatalf("%v %v", r, err)
	}
}

func TestGCDoesNotCollectAnUnverifiedReplacement(t *testing.T) {
	root := gcProject(t)
	path := filepath.Join(root, resultFile)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	opts := CleanupOptions{Action: "expire", IDs: []string{"result"}, Apply: true}
	if _, err := Cleanup(root, opts); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"gc", "retain"} {
		opts.Action = action
		report, err := Cleanup(root, opts)
		if err == nil || report == nil || report.Bytes != 0 || report.Applied {
			t.Fatalf("%s: %v %v", action, report, err)
		}
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != "replacement" {
		t.Fatal("unexpected replacement data", got, err)
	}
}
