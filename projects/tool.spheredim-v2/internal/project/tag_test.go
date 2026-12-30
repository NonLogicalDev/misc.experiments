package project

import (
	"bytes"
	"testing"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"google.golang.org/protobuf/encoding/protojson"
)

func TestRetentionTagSelection(t *testing.T) {
	root := gcProject(t)
	before := storedManifest(t, root)
	selection := TagSelection{Tag: pb.RetentionTag_MAINLINE, Checkpoints: []string{"model", "model"}, Artifacts: []string{"raw"}}
	report, err := Tag(root, selection, false)
	if err != nil || report.Applied || len(report.Changes) != 2 || !bytes.Equal(before, storedManifest(t, root)) {
		t.Fatalf("preview %v %v", report, err)
	}
	for _, bad := range []TagSelection{
		{}, {Tag: 99, Artifacts: []string{"raw"}}, {Checkpoints: []string{"model"}, Artifacts: []string{"missing"}}, {Checkpoints: []string{"result"}},
	} {
		if _, err := Tag(root, bad, true); err == nil || !bytes.Equal(before, storedManifest(t, root)) {
			t.Fatalf("invalid selection committed %v", bad)
		}
	}
	report, err = Tag(root, selection, true)
	if err != nil || !report.Applied || len(report.Changes) != 2 {
		t.Fatalf("apply %v %v", report, err)
	}
	report, err = Tag(root, selection, false)
	if err != nil || len(report.Changes) != 0 {
		t.Fatalf("repeat %v %v", report, err)
	}
	load := func() *pb.Project {
		t.Helper()
		p, err := Load(root)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	p := load()
	if p.Checkpoints[1].RetentionTag != pb.RetentionTag_MAINLINE || p.Checkpoints[2].RetentionTag != 0 || artifactIndex(p)["result"].RetentionTag != 0 || artifactIndex(p)["raw"].RetentionTag != pb.RetentionTag_MAINLINE {
		t.Fatal("unexpected inheritance", p)
	}
	data, err := protojson.Marshal(p)
	if err != nil || !bytes.Contains(data, []byte(`"retentionTag":"MAINLINE"`)) {
		t.Fatal(string(data), err)
	}
	selection.Tag = pb.RetentionTag_RETENTION_TAG_UNSPECIFIED
	if _, err := Tag(root, selection, true); err != nil || !bytes.Equal(before, storedManifest(t, root)) {
		t.Fatal("clear did not restore legacy manifest", err)
	}
	p.Checkpoints[1].RetentionTag = 99
	if Validate(p) == nil {
		t.Fatal("unknown checkpoint tag accepted")
	}
	p = load()
	p.Artifacts[0].RetentionTag = -1
	if Validate(p) == nil {
		t.Fatal("unknown artifact tag accepted")
	}
}

func TestRetentionTagIndependentOfAvailability(t *testing.T) {
	root := gcProject(t)
	for _, tag := range []pb.RetentionTag{pb.RetentionTag_INTERMEDIATE, pb.RetentionTag_TEMP} {
		if _, err := Tag(root, TagSelection{Tag: tag, Artifacts: []string{"result"}}, true); err != nil {
			t.Fatal(err)
		}
		report, err := Cleanup(root, CleanupOptions{Action: "impact", IDs: []string{"result"}})
		if err != nil || report.Artifacts[0].RetentionTag != tag.String() || report.Artifacts[0].Availability != "AVAILABLE" {
			t.Fatal(report, err)
		}
		if _, err := AssetPath(root, "result"); err != nil {
			t.Fatal(err)
		}
	}
	for _, action := range []string{"expire", "gc"} {
		if _, err := Cleanup(root, CleanupOptions{Action: action, IDs: []string{"result"}, Apply: true}); err != nil {
			t.Fatal(err)
		}
	}
	p, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	a := artifactIndex(p)["result"]
	if a.RetentionTag != pb.RetentionTag_TEMP || a.Availability != pb.Artifact_EVICTED {
		t.Fatal(a)
	}
}
