package main_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"connectrpc.com/connect"
	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	api "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1/proto_rpc_v1connect"
)

func TestStorageWorkflow(t *testing.T) {
	dir, results := t.TempDir(), t.TempDir()
	root := filepath.Join(dir, "project")
	write := func(name, text string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	invoke := func(ok bool, dest any, args ...string) {
		t.Helper()
		cmd := exec.Command(".local/bin/spheredim", args...)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		if ok != (err == nil) || cmd.ProcessState == nil {
			t.Fatalf("%v: %v\n%s", args, err, &stderr)
		}
		if path, ok := dest.(*string); ok {
			*path = strings.TrimSpace(string(out))
		} else if dest != nil {
			if err := json.Unmarshal(out, dest); err != nil {
				t.Fatalf("%v: %v\n%s", args, err, out)
			}
		}
	}

	// Only the program knows where the server's results directory lives.
	// The graph names the two published resources and one ordinary output.
	const route = "/api/resources/survey/results/"
	var online atomic.Bool
	var lists, heads, modelReads atomic.Int32
	mux := http.NewServeMux()
	mux.Handle("/api/rpc"+api.ArtifactRegistryListProcedure,
		connect.NewUnaryHandler(api.ArtifactRegistryListProcedure, func(context.Context, *connect.Request[pb.ListIn]) (*connect.Response[pb.ListOut], error) {
			lists.Add(1)
			names := []string{"unrelated"}
			if online.Load() {
				names = append(names, "survey")
			}
			return connect.NewResponse(&pb.ListOut{Names: names}), nil
		}))
	files := http.StripPrefix(route, http.FileServer(http.Dir(results)))
	mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "HEAD" {
			heads.Add(1)
		} else if r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/model.txt") {
			modelReads.Add(1)
		}
		files.ServeHTTP(w, r)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	write("producer.py", `import json, os, sys
from pathlib import Path
(Path(sys.argv[1]) / "started").touch()
attempt = os.environ["SPHEREDIM_ATTEMPT_ID"]
ports = json.loads(os.environ["SPHEREDIM_OUTPUT_LOCATIONS"])
prefix = "resource:survey/results/" + attempt + "/"
assert attempt and ports == {"model":prefix+"model.txt","trace":prefix+"trace.txt"}
for port, content in (("model","A"),("trace","B")):
    output = Path(sys.argv[1]) / ports[port].removeprefix("resource:survey/results/")
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(content)
Path("outputs/notes.txt").write_text("C")
`)
	write("project.proto.json", `{"id":"garden","artifacts":[
	  {"id":"writer","locations":["producer.py"],"mediaType":"text/plain"}
	]}`)
	invoke(true, nil, "init", dir, root)
	graph := write("storage.proto.json", fmt.Sprintf(`{
	  "id":"pipeline","revision":"1","content":{"typedConfig":{
	    "@type":"/spheredim.project.v1.Graph","nodes":[
	      {"id":"fit","typedConfig":{"@type":"/spheredim.project.v1.CommandNode"},
	       "dependencies":{"program":{"artifactId":"writer"}},
	       "outputs":{"model":{"mediaType":"text/plain","location":"resource:survey/results/{attempt}/model.txt","retentionTag":"MAINLINE"},
	                  "trace":{"mediaType":"text/plain","location":"resource:survey/results/{attempt}/trace.txt","retentionTag":"TEMP"},
	                  "notes":{"mediaType":"text/plain","retentionTag":"INTERMEDIATE"}},
	       "executor":{"typedConfig":{"@type":"/spheredim.compute.v1.Command",
	         "environment":{"typedConfig":{"@type":"/spheredim.compute.v1.Native"}},
	         "argv":["python3","inputs/producer.py",%q],"inputs":{"program":"producer.py"},"outputs":{"notes":"notes.txt"}}}},
	      {"id":"read","typedConfig":{"@type":"/spheredim.project.v1.CommandNode"},
	       "dependencies":{"a":{"upstream":{"nodeId":"fit","port":"model"}},
	                       "b":{"upstream":{"nodeId":"fit","port":"trace"}},
	                       "c":{"upstream":{"nodeId":"fit","port":"notes"}}},
	       "outputs":{"summary":{"mediaType":"text/plain"}},
	       "executor":{"typedConfig":{"@type":"/spheredim.compute.v1.Command",
	         "environment":{"typedConfig":{"@type":"/spheredim.compute.v1.Native"}},
	         "argv":["cat","inputs/a","inputs/b","inputs/c"],
	         "inputs":{"a":"a","b":"b","c":"c"},"stdoutPort":"summary",
	         "outputs":{"summary":"result.txt"}}}},
	      {"id":"stale","typedConfig":{"@type":"/spheredim.project.v1.CommandNode"},
	       "outputs":{"model":{"mediaType":"text/plain","location":"resource:survey/results/started"}},
	       "executor":{"typedConfig":{"@type":"/spheredim.compute.v1.Command",
	         "environment":{"typedConfig":{"@type":"/spheredim.compute.v1.Native"}},"argv":["true"]}}},
	      {"id":"missing","typedConfig":{"@type":"/spheredim.project.v1.CommandNode"},
	       "outputs":{"absent":{"mediaType":"text/plain","location":"resource:survey/results/{attempt}/missing.txt"}},
	       "executor":{"typedConfig":{"@type":"/spheredim.compute.v1.Command",
	         "environment":{"typedConfig":{"@type":"/spheredim.compute.v1.Native"}},"argv":["true"]}}}
	    ]}}
	}`, results))
	invoke(true, nil, "add-graph", root, graph)

	type plan struct {
		Inputs  map[string]struct{ Source string }
		Outputs map[string]string
	}
	type receipt struct {
		ID, Status      string
		Inputs, Outputs map[string]string
		NodeID          string            `json:"node_id"`
		Locations       map[string]string `json:"output_locations"`
	}
	const external = "resource:survey/results/{attempt}/"
	const local = "attempts/{attempt}/outputs/"
	invoke(false, nil, "run", root, "pipeline@1/fit")
	invoke(false, nil, "plan", root, "pipeline@1/fit", "--server", "https://a:b@example.org")
	invoke(false, nil, "run", root, "pipeline@1/fit", "--server", server.URL)
	if _, err := os.Stat(filepath.Join(results, "started")); !os.IsNotExist(err) || lists.Load() == 0 {
		t.Fatal("expected an offline provider to stop the run before the producer starts")
	}
	online.Store(true)
	expected := map[string]string{"model": external + "model.txt", "trace": external + "trace.txt", "notes": local + "notes.txt"}
	var fitPlan plan
	invoke(true, &fitPlan, "plan", root, "pipeline@1/fit", "--server", server.URL)
	if !maps.Equal(fitPlan.Outputs, expected) {
		t.Fatalf("planned %v, want %v", fitPlan.Outputs, expected)
	}
	var fit receipt
	invoke(true, &fit, "run", root, "pipeline@1/fit", "--server", server.URL)
	if fit.ID == "" || fit.Status != "complete" || heads.Load() < 2 {
		t.Fatalf("did not verify both external outputs: %+v, HEAD count %d", fit, heads.Load())
	}
	resolved := strings.Replace(external, "{attempt}", fit.ID, 1)
	var location string
	invoke(true, &location, "locate", root, fit.Outputs["model"])
	if location != resolved+"model.txt" {
		t.Fatalf("locate returned %q", location)
	}
	// An existing file must not make a no-op producer appear successful.
	invoke(false, nil, "run", root, "pipeline@1/stale", "--server", server.URL)
	if !maps.Equal(fit.Locations, map[string]string{"model": resolved + "model.txt", "trace": resolved + "trace.txt"}) {
		t.Fatalf("wrong receipt output locations: %+v", fit)
	}
	before := heads.Load()
	invoke(false, nil, "run", root, "pipeline@1/missing", "--server", server.URL)
	if heads.Load() <= before {
		t.Fatal("missing output was never checked")
	}
	var attempts []receipt
	invoke(true, &attempts, "attempts", root)
	if !slices.ContainsFunc(attempts, func(r receipt) bool {
		return r.ID == fit.ID && maps.Equal(r.Locations, fit.Locations)
	}) || !slices.ContainsFunc(attempts, func(r receipt) bool {
		return r.NodeID == "missing" && r.Status == "failed" &&
			r.Locations["absent"] == strings.Replace(external, "{attempt}", r.ID, 1)+"missing.txt"
	}) {
		t.Fatalf("missing recorded output locations: %+v", attempts)
	}
	var snapshot struct {
		Artifacts []struct {
			ID, RetentionTag, SizeBytes string
			Locations                   []string
		}
		Checkpoints []struct{ Outputs map[string]string }
	}
	invoke(true, &snapshot, "inspect", root)
	if len(snapshot.Checkpoints) != 1 || !maps.Equal(snapshot.Checkpoints[0].Outputs, fit.Outputs) || len(snapshot.Artifacts) != 4 {
		t.Fatalf("unexpected publication after missing output: %+v", snapshot)
	}
	for port, tag := range map[string]string{"model": "MAINLINE", "trace": "TEMP", "notes": "INTERMEDIATE"} {
		want := strings.Replace(expected[port], "{attempt}", fit.ID, 1)
		found := false
		for _, a := range snapshot.Artifacts {
			if a.ID == fit.Outputs[port] {
				found = a.RetentionTag == tag && a.SizeBytes == "1" && slices.Equal(a.Locations, []string{want})
			}
		}
		if !found {
			t.Fatalf("missing %s output %s at %s: %+v", tag, port, want, snapshot.Artifacts)
		}
	}

	override := write("overrides.json", fmt.Sprintf(`{%q:{"path":%q}}`, fit.Outputs["model"], write("alternate.txt", "X")))
	for _, tc := range []struct {
		flags []string
		want  string
		reads int32
	}{
		{nil, "ABC", 1}, {[]string{"--resources", override}, "XBC", 0},
	} {
		args := append([]string{root, "pipeline@1/read", "--server", server.URL}, tc.flags...)
		var readPlan plan
		invoke(true, &readPlan, append([]string{"plan"}, args...)...)
		if readPlan.Inputs["b"].Source != server.URL+route+fit.ID+"/trace.txt" {
			t.Fatalf("incorrect resource URL: %+v", readPlan.Inputs)
		}
		var r receipt
		modelReads.Store(0)
		invoke(true, &r, append([]string{"run"}, args...)...)
		if !maps.Equal(r.Inputs, map[string]string{"a": fit.Outputs["model"], "b": fit.Outputs["trace"], "c": fit.Outputs["notes"]}) {
			t.Fatalf("lost upstream identities: %v", r.Inputs)
		}
		var path string
		invoke(true, &path, "locate", root, r.Outputs["summary"])
		data, err := os.ReadFile(path)
		if err != nil || string(data) != tc.want || modelReads.Load() != tc.reads {
			t.Fatalf("downstream read %q with %d model requests, want %q with %d requests: %v", data, modelReads.Load(), tc.want, tc.reads, err)
		}
	}
}
