package worker

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// Run this test binary as a tiny native worker tool with literal arguments.
func tool(args ...string) []string {
	return append([]string{os.Args[0], "--worker-fixture"}, args...)
}

func TestMain(m *testing.M) {
	if len(os.Args) < 3 || os.Args[1] != "--worker-fixture" {
		os.Exit(m.Run())
	}
	must := func(err error) {
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
	}
	switch os.Args[2] {
	case "stage":
		data, err := os.ReadFile("inputs/a/b")
		must(err)
		_, err = os.Stdout.Write(data)
		must(err)
		must(os.Chmod("inputs/a/b", 0600))
		must(os.WriteFile("inputs/a/b", []byte("changed"), 0600))
		fmt.Fprintln(os.Stderr, "log")
	case "fail":
		fmt.Println("out")
		fmt.Fprintln(os.Stderr, "err")
		os.Exit(17)
	case "literal":
		fmt.Print(os.Args[3])
	case "link":
		must(os.Symlink("../run.log", "outputs/link"))
	case "redirect":
		must(os.WriteFile("scratch/data", nil, 0600))
		must(os.Remove("outputs/result"))
		must(os.Symlink("../scratch", "outputs/result"))
	case "noop":
	default:
		os.Exit(2)
	}
}

func TestPortPaths(t *testing.T) {
	for _, names := range [][]string{
		{""}, {"."}, {"/out"}, {"../out"}, {"a/../x"}, {"a//x"}, {"a/"}, {`C:\x`},
		{"a", "a"}, {"a/b", "a"}, {"FILE", "file"},
	} {
		if err := validatePaths(names); err == nil {
			t.Errorf("accepted invalid paths %q", names)
		}
	}
	if err := validatePaths([]string{"a/b", "a/c"}); err != nil {
		t.Fatal(err)
	}
}

func checkContents(t *testing.T, file, want string) {
	t.Helper()
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != want {
		t.Errorf("%s contains %q, want %q", file, data, want)
	}
}

func TestInputIsolationAndStdout(t *testing.T) {
	source := filepath.Join(t.TempDir(), "source")
	if err := os.WriteFile(source, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	job := Job{
		Argv:    tool("stage"),
		Inputs:  map[string]string{"a/b": source},
		Outputs: []string{"result/data"},
		Stdout:  "result/data",
	}
	if code, err := Run(context.Background(), job, dir); code != 0 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
	checkContents(t, source, "original")
	checkContents(t, filepath.Join(dir, "outputs/result/data"), "original")
	checkContents(t, filepath.Join(dir, "run.log"), "log\n")
	if _, err := Run(context.Background(), job, dir); err == nil {
		t.Error("reused an existing attempt")
	}
}

func TestToolFailure(t *testing.T) {
	dir := t.TempDir()
	job := Job{
		Argv:    tool("fail"),
		Outputs: []string{"absent"},
	}
	if code, err := Run(context.Background(), job, dir); code != 17 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
	checkContents(t, filepath.Join(dir, "run.log"), "out\nerr\n")
}

func TestLiteralArguments(t *testing.T) {
	dir := t.TempDir()
	const literal = "$(touch scratch/expanded) * ;"
	job := Job{Argv: tool("literal", literal), Stdout: "data", Outputs: []string{"data"}}
	if code, err := Run(context.Background(), job, dir); code != 0 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
	checkContents(t, filepath.Join(dir, "outputs/data"), literal)
}

func TestSetupAndOutputFailures(t *testing.T) {
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(os.Args[0], link); err != nil {
		t.Fatal(err)
	}
	for name, job := range map[string]Job{
		"launch":            {Argv: []string{"/no/such/command"}},
		"undeclared stdout": {Argv: tool("noop"), Stdout: "unknown"},
		"input symlink":     {Argv: tool("noop"), Inputs: map[string]string{"in": link}},
		"missing output":    {Argv: tool("noop"), Outputs: []string{"missing"}},
		"output symlink":    {Argv: tool("link"), Outputs: []string{"link"}},
		"directory symlink": {
			Argv:    tool("redirect"),
			Outputs: []string{"result/data"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			if code, err := Run(context.Background(), job, t.TempDir()); code != -1 || err == nil {
				t.Fatalf("expected worker failure, got exit %d: %v", code, err)
			}
		})
	}
}

func TestCanceled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if code, err := Run(ctx, Job{Argv: tool("noop")}, t.TempDir()); code != -1 || !errors.Is(err, context.Canceled) {
		t.Fatalf("expected canceled worker, got exit %d: %v", code, err)
	}
}
