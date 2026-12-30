package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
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
	case "range":
		req, err := http.NewRequest("GET", os.Args[3]+"/prim.usda?path=%2FRoot&attribute=points", nil)
		must(err)
		req.Header.Set("Range", "bytes=2-4")
		res, err := http.DefaultClient.Do(req)
		must(err)
		if res.StatusCode != http.StatusPartialContent {
			os.Exit(3)
		}
		_, err = io.Copy(os.Stdout, res.Body)
		must(err)
		must(res.Body.Close())
	case "progress":
		file := os.Getenv("SPHEREDIM_PROGRESS_FILE")
		if !filepath.IsAbs(file) {
			os.Exit(4)
		}
		fmt.Print("data")
		fmt.Fprintln(os.Stderr, "log")
		if os.Args[3] == "directory" {
			must(os.Mkdir(file, 0700))
			break
		}
		must(os.WriteFile(file, []byte(os.Args[3]), 0600))
		if len(os.Args) > 4 {
			for {
				if _, err := os.Stat("scratch/continue"); err == nil {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			time.Sleep(1100 * time.Millisecond)
			must(os.WriteFile(file, []byte(os.Args[4]), 0600))
			os.Exit(17)
		}
	case "literal":
		fmt.Print(os.Args[3])
	case "output-env":
		var ports map[string]string
		must(json.Unmarshal([]byte(os.Getenv("SPHEREDIM_OUTPUT_LOCATIONS")), &ports))
		fmt.Println(os.Getenv("SPHEREDIM_ATTEMPT_ID"))
		fmt.Println(ports["mesh"])
		fmt.Println(ports["view"])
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

func checkLog(t *testing.T, log string, want ...string) {
	t.Helper()
	for _, expected := range want {
		line, rest, ok := strings.Cut(log, "\n")
		if !ok {
			t.Fatalf("expected a complete line for %q, got %q", expected, log)
		}
		stamp, got, ok := strings.Cut(line, " ")
		if _, err := time.Parse("2006-01-02T15:04:05.000Z", stamp); err != nil || !ok || got != expected {
			t.Fatalf("expected UTC timestamp and %q, got %q", expected, line)
		}
		log = rest
	}
	if log != "" {
		t.Fatalf("unexpected log tail %q", log)
	}
}

func checkRunLog(t *testing.T, dir string, want ...string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, "run.log"))
	if err != nil {
		t.Fatal(err)
	}
	checkLog(t, string(data), want...)
}

func TestLogSplitWrites(t *testing.T) {
	var log strings.Builder
	lines := NewLogWriter(&log)
	for _, chunk := range []string{"on", "e\r", "", "\ntwo\rthree\n\nf", "our\r\nfive"} {
		if n, err := lines.Write([]byte(chunk)); n != len(chunk) || err != nil {
			t.Fatalf("write %q: %d bytes, %v", chunk, n, err)
		}
		if chunk == "on" && !strings.HasSuffix(log.String(), "Z on") {
			t.Fatalf("first fragment not visible immediately: %q", log.String())
		}
	}
	if err := lines.finish(); err != nil {
		t.Fatal(err)
	}
	checkLog(t, log.String(), "one", "two", "three", "", "four", "five")
}

func TestInputIsolationAndStdout(t *testing.T) {
	const binary = "original\x00\xff\r\none\rtwo\n"
	source := filepath.Join(t.TempDir(), "source")
	if err := os.WriteFile(source, []byte(binary), 0600); err != nil {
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
	checkContents(t, source, binary)
	checkContents(t, filepath.Join(dir, "outputs/result/data"), binary)
	checkRunLog(t, dir, "log")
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
	checkRunLog(t, dir, "out", "err")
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

func TestProgramOutputLocations(t *testing.T) {
	t.Setenv("SPHEREDIM_ATTEMPT_ID", "inherited")
	t.Setenv("SPHEREDIM_OUTPUT_LOCATIONS", "inherited")
	var job Job
	if err := json.Unmarshal([]byte(`{"outputLocations":{"mesh":"resource:survey/{attempt}/{attempt}.usdz","view":"resource:survey/index.json"}}`), &job); err != nil {
		t.Fatal(err)
	}
	job.Argv = tool("output-env")
	dir := filepath.Join(t.TempDir(), "run-1.2")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	t.Chdir(dir)
	if code, err := Run(context.Background(), job, "."); code != 0 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
	checkRunLog(t, dir, "run-1.2", "resource:survey/run-1.2/run-1.2.usdz", "resource:survey/index.json")
	if entries, err := os.ReadDir("outputs"); err != nil || len(entries) != 0 {
		t.Fatalf("expected no local outputs, got %v, %v", entries, err)
	}

	// Reuse the same templates for another attempt alongside a local file.
	job.Stdout, job.Outputs = "report", []string{"report"}
	if err := os.Mkdir("run-2", 0700); err != nil {
		t.Fatal(err)
	}
	if code, err := Run(context.Background(), job, "run-2"); code != 0 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
	checkContents(t, "run-2/outputs/report", "run-2\nresource:survey/run-2/run-2.usdz\nresource:survey/index.json\n")
}

func TestOutputLocationAttemptID(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "unsafe%2Fid")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	job := Job{Argv: tool("noop"), OutputLocations: map[string]string{"mesh": "resource:survey/{attempt}/mesh"}}
	if code, err := Run(context.Background(), job, dir); code != -1 || err == nil {
		t.Fatalf("expected invalid attempt ID, got exit %d: %v", code, err)
	}
	// Existing jobs without templates have no attempt ID requirement.
	job.OutputLocations = nil
	if code, err := Run(context.Background(), job, dir); code != 0 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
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
