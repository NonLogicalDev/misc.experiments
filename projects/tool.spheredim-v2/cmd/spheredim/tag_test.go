package main

import (
	"path/filepath"
	"testing"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"github.com/alecthomas/kong"
)

func TestTagCommand(t *testing.T) {
	previous := cli
	t.Cleanup(func() { cli = previous })
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	load := func() *pb.Project {
		p, err := project.Load(root)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	p := load()
	run := func(label string, flags ...string) error {
		parser, err := kong.New(&cli)
		if err != nil {
			t.Fatal(err)
		}
		args, err := parser.Parse(append([]string{"tag", root, label, "--checkpoint", p.Checkpoints[0].Id, "--artifact", p.Artifacts[0].Id, "--artifact", p.Artifacts[1].Id}, flags...))
		if err != nil {
			return err
		}
		return execute(args)
	}
	if err := run("mainline"); err != nil || load().Checkpoints[0].RetentionTag != 0 {
		t.Fatal("preview", err)
	}
	if err := run("temporary", "--apply"); err == nil {
		t.Fatal("invalid tag accepted")
	}
	for _, tc := range []struct {
		input string
		want  pb.RetentionTag
	}{
		{"mainline", pb.RetentionTag_MAINLINE}, {"intermediate", pb.RetentionTag_INTERMEDIATE}, {"temp", pb.RetentionTag_TEMP}, {"clear", pb.RetentionTag_RETENTION_TAG_UNSPECIFIED},
	} {
		if err := run(tc.input, "--apply"); err != nil {
			t.Fatal(err)
		}
		got := load()
		if got.Checkpoints[0].RetentionTag != tc.want || got.Artifacts[0].RetentionTag != tc.want || got.Artifacts[1].RetentionTag != tc.want {
			t.Fatalf("wrong tag after %s", tc.input)
		}
	}
}
