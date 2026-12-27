package main

import (
	"path/filepath"
	"slices"
	"testing"

	"github.com/alecthomas/kong"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func TestAddAssetMemberFlags(t *testing.T) {
	previous := cli
	t.Cleanup(func() { cli = previous })
	parser, err := kong.New(&cli)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(t.TempDir(), "photos")
	if err := project.Init("../../examples/photos", root); err != nil {
		t.Fatal(err)
	}
	args, err := parser.Parse([]string{
		"add-asset", root, "../../examples/walk/poses.json",
		"--media-type", "application/json",
		"--content-type", "application/vnd.example.poses+json",
		"--member-media-type", "image/jpeg",
		"--member-media-type", "image/png",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := execute(args); err != nil {
		t.Fatal(err)
	}
	p, err := project.Load(root)
	if err != nil {
		t.Fatal(err)
	}
	a := p.Artifacts[len(p.Artifacts)-1]
	if a.MediaType != "application/json" || a.GetContentType() != "application/vnd.example.poses+json" ||
		!slices.Equal(a.MemberMediaTypes, []string{"image/jpeg", "image/png"}) {
		t.Fatalf("incorrect CLI import: %v", a)
	}
}
