package engine

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"google.golang.org/protobuf/encoding/protojson"
)

func TestReconstructionGraphs(t *testing.T) {
	for _, name := range []string{"ios", "walk"} {
		t.Run(name, func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join("../../adapters", name, "project.proto.json"))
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
