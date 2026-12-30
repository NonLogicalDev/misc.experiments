package main_test

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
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
	var before struct {
		ID          string
		Checkpoints []struct {
			ID      string
			Outputs map[string]string
		}
	}
	invoke(true, &before, "inspect", root)
	if before.ID != "walk" || len(before.Checkpoints) != 1 || before.Checkpoints[0].Outputs["scores"] != "scores" {
		t.Fatal("missing input checkpoint")
	}
	var plan struct {
		Inputs  map[string]struct{ Artifact, Upstream string }
		Outputs map[string]string
	}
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
	if len(after.Checkpoints) != 3 || after.Checkpoints[0].ID != before.Checkpoints[0].ID {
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

func TestGenerateAfterSchemaRename(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"go.mod", "go.sum", "build.go"} {
		b, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, name), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	run := func(args ...string) {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), "go", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GOWORK=off")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("go %v: %v %s", args, err, out)
		}
	}
	run("mod", "edit", "-module=example.com/fixture")
	source := filepath.Join(dir, "proto")
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	const schema = `syntax = "proto3";
	package sample;
	option go_package = "example.com/fixture/gen;sample";
	message ReadIn {}
	message ReadOut {}
	service Files { rpc Read(ReadIn) returns (ReadOut); }
	`
	old := filepath.Join(source, "old.proto")
	if err := os.WriteFile(old, []byte(schema), 0600); err != nil {
		t.Fatal(err)
	}
	run("run", "build.go", "generate")
	gen := filepath.Join(dir, "gen")
	manual := filepath.Join(gen, "manual.pb.go")
	if err := os.WriteFile(manual, []byte("package sample"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(old, filepath.Join(source, "new.proto")); err != nil {
		t.Fatal(err)
	}
	run("run", "build.go", "generate")
	if b, err := os.ReadFile(manual); err != nil || string(b) != "package sample" {
		t.Fatal("changed handwritten code", err)
	}
	// The renamed service must compile without duplicate declarations.
	run("test", "./gen/...")
	if _, err := os.Stat(filepath.Join(gen, "old_pb2.py")); !os.IsNotExist(err) {
		t.Fatal("stale Python module", err)
	}
	if _, err := os.Stat(filepath.Join(gen, "new_pb2.py")); err != nil {
		t.Fatal(err)
	}
}
