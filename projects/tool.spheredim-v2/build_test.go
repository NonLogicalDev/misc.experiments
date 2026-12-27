package main

import (
	"bytes"
	"encoding/json"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/engine"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

// Test the same CLI that build.go installs, including exit codes and wire formats.
func TestProjectWorkflow(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	invoke := func(success bool, dest any, args ...string) {
		t.Helper()
		var stderr bytes.Buffer
		c := exec.Command(".local/bin/spheredim", args...)
		c.Stderr = &stderr
		stdout, err := c.Output()
		if success != (err == nil) || (!success && c.ProcessState == nil) {
			t.Fatalf("%v: %v\n%s", args, err, stderr.String())
		}
		if dest == nil {
			return
		}
		if path, ok := dest.(*string); ok {
			*path = strings.TrimSpace(string(stdout))
		} else if err := json.Unmarshal(stdout, dest); err != nil {
			t.Fatalf("%v: %v\n%s", args, err, stdout)
		}
	}

	invoke(true, nil, "init", "examples/walk", root)
	before, err := project.Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if before.Id != "walk" || len(before.Checkpoints) != 1 || before.Checkpoints[0].Outputs["scores"] != "scores" {
		t.Fatal("missing input checkpoint")
	}
	var plan engine.Plan
	invoke(true, &plan, "plan", root, "evaluation@1/compare")
	if plan.Inputs["scores"].Upstream != "source.scores" || plan.Inputs["program"].Artifact != "program" || plan.Outputs["comparison"] == "" {
		t.Fatalf("incomplete bindings: %+v", plan)
	}
	invoke(false, nil, "plan", root, "unknown-node")
	invoke(false, nil, "plan", root, "source")
	invoke(false, nil, "locate", root, "unknown-asset")

	type receipt struct {
		ID         string
		Status     string
		Checkpoint string `json:"checkpoint_id"`
		Outputs    map[string]string
	}
	var runs [2]receipt
	for i := range runs {
		r := &runs[i]
		invoke(true, r, "run", root, "compare")
		if r.Status != "complete" || r.ID == "" || r.Checkpoint == "" || r.Outputs["comparison"] == "" {
			t.Fatalf("incomplete receipt: %+v", r)
		}
		var path string
		invoke(true, &path, "locate", root, r.Outputs["comparison"])
		if !filepath.IsAbs(path) {
			t.Fatal(path)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var report map[string]any
		want := map[string]any{"baseline": "baseline", "candidate": "candidate", "edge_error_change_pct": float64(-15)}
		if json.Unmarshal(data, &report) != nil || !reflect.DeepEqual(report, want) {
			t.Fatalf("report: %s", data)
		}
	}
	var history []receipt
	invoke(true, &history, "attempts", root)
	if runs[0].ID == runs[1].ID || runs[0].Checkpoint == runs[1].Checkpoint || !reflect.DeepEqual(history, []receipt{runs[1], runs[0]}) {
		t.Fatalf("unexpected history: %+v", history)
	}
	var after struct {
		Checkpoints []struct {
			ID      string
			Outputs map[string]string
			Parents []string `json:"parentIds"`
			Origins []struct {
				Attempt string `json:"attemptId"`
			}
		}
	}
	invoke(true, &after, "inspect", root)
	if len(after.Checkpoints) != 3 || after.Checkpoints[0].ID != before.Checkpoints[0].Id {
		t.Fatal("lost original checkpoint")
	}
	for i, r := range runs {
		cp := after.Checkpoints[i+1]
		if cp.ID != r.Checkpoint || cp.Outputs["comparison"] != r.Outputs["comparison"] ||
			!reflect.DeepEqual(cp.Parents, []string{"refined"}) || len(cp.Origins) != 1 || cp.Origins[0].Attempt != r.ID {
			t.Fatalf("incorrect provenance: %+v", cp)
		}
	}

	bad := filepath.Join(dir, "bad-input")
	if err := os.CopyFS(bad, os.DirFS("examples/walk")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bad, "scores.json"), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	failed := filepath.Join(dir, "failed")
	invoke(true, nil, "init", bad, failed)
	var failure receipt
	invoke(false, &failure, "run", failed, "compare")
	after.Checkpoints = nil
	invoke(true, &after, "inspect", failed)
	if failure.Status != "failed" || failure.Checkpoint != "" || len(after.Checkpoints) != 1 || after.Checkpoints[0].ID != "refined" {
		t.Fatalf("failed attempt published results: %+v", failure)
	}
}

func TestSubsystemNames(t *testing.T) {
	files, err := filepath.Glob("proto/*/*/v*/*.proto")
	if err != nil || len(files) == 0 {
		t.Fatal("no versioned protobuf sources found", err)
	}
	for _, src := range files {
		rel, err := filepath.Rel("proto", src)
		if err != nil {
			t.Fatal(err)
		}
		dir := filepath.Dir(rel)
		version := filepath.Base(dir)
		subsystem := filepath.Base(filepath.Dir(dir))
		file := filepath.Join("gen", strings.TrimSuffix(rel, ".proto")+".pb.go")
		header, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.PackageClauseOnly)
		if err != nil {
			t.Fatal(err)
		}
		want := "proto_" + subsystem + "_" + version
		if header.Name.Name != want {
			t.Errorf("%s: expected Go package %s, got %s", src, want, header.Name.Name)
		}
	}
}

func TestPruneBindings(t *testing.T) {
	gen, source := t.TempDir(), t.TempDir()
	const header = "// Code generated by protoc-gen-go. DO NOT EDIT.\n// source: "
	files := map[string]string{
		"old.pb.go":    header + "old.proto\n",
		"live.pb.go":   header + "live.proto\n",
		"manual.pb.go": "package manual\n",
		"other.pb.go":  header + "another.proto\n",
	}
	if err := os.WriteFile(filepath.Join(source, "live.proto"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(gen, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := pruneBindings(gen, source); err != nil {
		t.Fatal(err)
	}
	for name := range files {
		_, err := os.Stat(filepath.Join(gen, name))
		if name == "old.pb.go" && !os.IsNotExist(err) || name != "old.pb.go" && err != nil {
			t.Errorf("unexpected state for %s: %v", name, err)
		}
	}
}
