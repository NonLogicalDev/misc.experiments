package engine

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/worker"
	"google.golang.org/protobuf/encoding/protojson"
)

func TestResolveWorkerResources(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	bindings := map[string]worker.Resource{
		"program": {URL: "https://example.org/edge.jq"},
		"other":   {Path: "unrelated"},
	}
	resolve := func() (*Plan, error) { return ResolveWithResources(root, "compare", bindings) }
	plan, err := resolve()
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Job.Resources) != 1 || plan.Job.Resources["edge.jq"] != bindings["program"] ||
		len(plan.Job.Inputs) != 1 || plan.Job.Inputs["scores.json"] == "" ||
		plan.Inputs["program"].Stage != "inputs/edge.jq" || plan.Inputs["program"].Artifact != "program" {
		t.Fatalf("wrong resource bindings: %+v", plan)
	}
	for _, invalid := range []worker.Resource{{}, {URL: "file:///tmp/local"}, {Path: "local", Direct: true}} {
		bindings["program"] = invalid
		if _, err := resolve(); err == nil {
			t.Errorf("invalid resource accepted: %+v", invalid)
		}
	}
	bindings["program"] = plan.Job.Resources["edge.jq"]
	for _, action := range []string{"expire", "gc"} {
		if report, err := project.Cleanup(root, project.CleanupOptions{
			Action: action, Apply: true, IncludeImports: true, IDs: []string{"program"},
		}); err != nil {
			t.Fatalf("%s: %v, %v", action, report, err)
		}
		if _, err := resolve(); !errors.Is(err, project.ErrUnavailable) {
			t.Errorf("trusted binding bypassed %s: %v", action, err)
		}
		if _, err := plan.Run(t.Context()); !errors.Is(err, project.ErrUnavailable) {
			t.Errorf("previous plan bypassed %s: %v", action, err)
		}
	}
}

func TestReconstructionGraphs(t *testing.T) {
	for _, name := range []string{"ios-3d-scanner", "insta-360"} {
		t.Run(name, func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join("../../addons/adapters", name, "project.proto.json"))
			if err != nil {
				t.Fatal(err)
			}
			p := new(proto_project_v1.Project)
			if err := protojson.Unmarshal(data, p); err != nil {
				t.Fatal(err)
			}
			if err := project.Validate(p); err != nil {
				t.Fatal(err)
			}
			r, g, n, err := selectNode(p, "page")
			if err != nil {
				t.Fatal(err)
			}
			dep := n.Dependencies["splat"]
			if _, _, err := resolveInput(p, r, g, dep); err == nil {
				t.Fatal("resolved an unpublished output")
			}
			record := func(revision, id string) {
				origin := &proto_project_v1.Origin{NodeId: "train", Graph: &proto_project_v1.ResourceRef{Id: r.Id, Revision: revision}}
				p.Checkpoints = append(p.Checkpoints, &proto_project_v1.Checkpoint{Id: id, Origins: []*proto_project_v1.Origin{origin}, Outputs: map[string]string{"splat": id + "-ply"}})
			}
			record("old", "unrelated")
			record(r.Revision, "first")
			id, parent, err := resolveInput(p, r, g, dep)
			if err != nil || id != "first-ply" || parent.GetId() != "first" {
				t.Fatalf("wrong checkpoint %s %v", id, err)
			}
			record(r.Revision, "second")
			if _, _, err := resolveInput(p, r, g, dep); err == nil || !strings.Contains(err.Error(), "multiple checkpoints") {
				t.Fatal("ambiguous result", err)
			}
		})
	}
}

func TestViewerNodeDoesNotSchedule(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "photos")
	if err := project.Init("../../examples/photos", root); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "review.proto.json")
	const graph = `{
		"id":"review","revision":"1",
		"content":{"typedConfig":{"@type":"/spheredim.project.v1.Graph","nodes":[{
			"id":"inspect","typedConfig":{"@type":"/spheredim.project.v1.ViewerNode"},
			"dependencies":{"poses":{"artifactId":"cameras"}},
			"viewers":[{"typedConfig":{"@type":"/spheredim.viewer.v1.ViewerPanel","module":"photos"}}]
		}]}}
	}`
	if err := os.WriteFile(file, []byte(graph), 0600); err != nil {
		t.Fatal(err)
	}
	if err := project.AddGraph(root, file); err != nil {
		t.Fatal(err)
	}
	plan, err := Resolve(root, "review@1/inspect")
	if plan != nil || err == nil || !strings.Contains(err.Error(), "no runnable handler") {
		t.Fatalf("unexpected viewer plan: %v, %v", plan, err)
	}
}
