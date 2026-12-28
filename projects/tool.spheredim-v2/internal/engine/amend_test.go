package engine

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/anypb"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func TestAmendNodePreservesHistory(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	const source = "evaluation@1/compare"
	original, err := Resolve(root, source)
	if err != nil {
		t.Fatal(err)
	}
	original.Tools = nil
	original.Job.Argv = []string{"sh", "-c", "printf '{}'"}
	receipt, err := original.Run(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	before, err := project.Load(root)
	if err != nil {
		t.Fatal(err)
	}

	patch := []byte(`{
		"title":"Retry", "notes":null,
		"dependencies":{"scores":{"artifactId":"scores"}},
		"executor":{"typedConfig":{
			"@type":"/spheredim.compute.v1.Command",
			"environment":{"typedConfig":{"@type":"/spheredim.compute.v1.Native"}},
			"argv":["cat","inputs/data.json"],
			"inputs":{"scores":"data.json"},
			"outputs":{"comparison":"out.json"},"stdoutPort":"comparison"
		}}
	}`)
	for _, apply := range []bool{false, true} {
		result, err := AmendNode(root, source, "retry", patch, apply)
		if err != nil {
			t.Fatal(err)
		}
		if result.Applied != apply || result.Source != source || result.Target != "evaluation@retry/compare" ||
			!json.Valid(result.Before) || !json.Valid(result.After) {
			t.Fatalf("unexpected change: %+v", result)
		}
		after, err := project.Load(root)
		if err != nil {
			t.Fatal(err)
		}
		if apply {
			if len(after.Resources) != len(before.Resources)+1 {
				t.Fatal("expected one additional graph")
			}
			after.Resources = after.Resources[:len(before.Resources)]
		}
		if !proto.Equal(before, after) {
			t.Fatal("changed the existing manifest")
		}
	}
	oldPlan, err := Resolve(root, source)
	if err != nil {
		t.Fatal(err)
	}
	newPlan, err := Resolve(root, "evaluation@retry/compare")
	if err != nil {
		t.Fatal(err)
	}
	if oldPlan.Job.Argv[0] != "jq" || newPlan.Job.Argv[0] != "cat" || len(newPlan.Inputs) != 1 ||
		newPlan.Job.Stdout != "out.json" || newPlan.Inputs["scores"].Stage != "inputs/data.json" ||
		newPlan.node.Notes != "" || newPlan.node.Title != "Retry" || len(newPlan.node.Viewers) == 0 {
		t.Fatalf("incorrect amended plan: %+v", newPlan)
	}
	saved, err := project.Attempt(root, receipt.State.Origin.AttemptId)
	if err != nil || !proto.Equal(receipt, saved) {
		t.Fatalf("changed previous run: %v, %v", saved, err)
	}
	if _, err := AmendNode(root, "compare", "again", patch, true); err == nil {
		t.Fatal("ambiguous source accepted")
	}
}

func TestAmendNodeRejectsInvalidChanges(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	before, err := project.Load(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ revision, patch string }{
		{"1", `{"title":"duplicate revision"}`},
		{"bad/rev", `{"title":"bad revision"}`},
		{"2", `{"id":"renamed"}`},
		{"2", `{"title":"Edge comparison"}`},
		{"2", `{"tilte":"typo"}`},
		{"2", `{"title":"a","title":"b"}`},
		{"2", `{"dependencies":{}}`},
		{"2", `{"dependencies":{"program":{"artifactId":"missing"},"scores":{"artifactId":"scores"}}}`},
		{"2", `{"checkpointId":"missing"}`},
		{"2", `{"typedConfig":null}`},
		{"2", `{"executor":null}`},
		{"2", `{"executor":{"typedConfig":{"@type":"/spheredim.compute.v1.Command","environment":{"typedConfig":{"@type":"/spheredim.compute.v1.Native"}},"argv":["test"],"outputs":{"comparison":"../out"},"inputs":{"program":"script","scores":"data"}}}}`},
		{"2", `{"executor":{"typedConfig":{"@type":"/spheredim.compute.v1.Command"}}}`},
	} {
		for _, apply := range []bool{false, true} {
			if _, err := AmendNode(root, "compare", tc.revision, []byte(tc.patch), apply); err == nil {
				t.Errorf("accepted %s apply=%v", tc.patch, apply)
			}
		}
	}
	after, err := project.Load(root)
	if err != nil || !proto.Equal(before, after) {
		t.Fatalf("invalid amendment changed project: %v", err)
	}
}

func TestPatchNodePreservesOpaqueData(t *testing.T) {
	opaque := &anypb.Any{TypeUrl: "/custom.Filter", Value: []byte{8, 1}}
	n := &pb.Node{Id: "x", TypedConfig: opaque, CheckpointId: "old", Notes: "before"}
	if err := patchNode(n, []byte(`{"checkpoint_id":"","notes":"after","viewers":[]}`)); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(n.TypedConfig.Value, []byte{8, 1}) || n.Notes != "after" || n.CheckpointId != "" {
		t.Fatal(n)
	}
}
