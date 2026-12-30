package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/alecthomas/kong"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/worker"
)

func TestResourceCommands(t *testing.T) {
	previous := cli
	t.Cleanup(func() { cli = previous })
	dir := t.TempDir()
	write := func(name, data string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	write("project.proto.json", `{
		"id":"demo",
		"artifacts":[{"id":"capture","locations":["resource:survey/raw/path"]}],
		"checkpoints":[{"id":"start","outputs":{"scan":"capture"}}],
		"resources":[{"id":"pipeline","revision":"1","content":{"typedConfig":{
			"@type":"/spheredim.project.v1.Graph","nodes":[
				{"id":"base","checkpointId":"start","typedConfig":{"@type":"/spheredim.project.v1.CheckpointNode"}},
				{"id":"copy","typedConfig":{"@type":"/spheredim.project.v1.CommandNode"},
				 "dependencies":{"input":{"upstream":{"nodeId":"base","port":"scan"}}},
				 "outputs":{"result":{"mediaType":"text/plain"}},
				 "executor":{"typedConfig":{"@type":"/spheredim.compute.v1.Command",
					"environment":{"typedConfig":{"@type":"/spheredim.compute.v1.Native"}},
					"argv":["cat","{resource:bytes.txt}"],"inputs":{"input":"bytes.txt"},
					"outputs":{"result":"result.txt"},"stdoutPort":"result"}}}
			]}}}]
	}`)
	root := filepath.Join(dir, "demo")
	if err := project.Init(dir, root); err != nil {
		t.Fatal(err)
	}
	run := func(command string, flags ...string) error {
		t.Helper()
		cli = previous
		parser, err := kong.New(&cli)
		if err != nil {
			t.Fatal(err)
		}
		args, err := parser.Parse(append([]string{command, root, "copy"}, flags...))
		if err != nil {
			t.Fatal(err)
		}
		return execute(args)
	}
	if err := run("plan"); err == nil {
		t.Fatal("project resource location supplied a worker binding")
	}
	for _, bad := range []string{
		`{"input":{"path":"file"}}`, `{"bytes.txt":{"path":"file"}}`, `{"capture":{"path":"file","typo":true}}`,
		`{"capture":{"path":"file"}} {}`, `null`,
	} {
		if err := run("plan", "--resources", write("bad.json", bad)); err == nil {
			t.Errorf("accepted invalid or mismatched bindings %s", bad)
		}
	}
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/resources/survey/raw/path" {
			t.Errorf("unexpected URL %s", r.URL.Path)
		}
		w.Write([]byte("survey"))
	}))
	defer remote.Close()
	local := write("worker file", "survey")
	for _, source := range []worker.Resource{
		{Path: local}, {Path: local, Direct: true},
		{Path: filepath.Join(dir, "absent"), URL: remote.URL + "/api/resources/survey/raw/path"},
	} {
		direct := source.Direct
		data, err := json.Marshal(map[string]worker.Resource{"capture": source})
		if err != nil {
			t.Fatal(err)
		}
		bindings := write("resources.json", string(data))
		for _, command := range []string{"plan", "run"} {
			if err := run(command, "--resources", bindings); err != nil {
				t.Fatalf("%s: %v", command, err)
			}
		}
		p, err := project.Load(root)
		if err != nil {
			t.Fatal(err)
		}
		cp := p.Checkpoints[len(p.Checkpoints)-1]
		id := cp.Origins[0].AttemptId
		receipt, err := project.Attempt(root, id)
		if err != nil || receipt.Inputs["input"] != "capture" || cp.ParentIds[0] != "start" {
			t.Fatalf("lost original binding: %v, %v, %v", cp, receipt, err)
		}
		result, err := project.Locate(root, p, cp.Outputs["result"])
		if err != nil {
			t.Fatal(err)
		}
		if got, err := os.ReadFile(result); err != nil || string(got) != "survey" {
			t.Fatalf("wrong output %q: %v", got, err)
		}
		_, err = os.Stat(filepath.Join(root, "attempts", id, "inputs", "bytes.txt"))
		if direct && !os.IsNotExist(err) || !direct && err != nil {
			t.Fatalf("wrong staging behavior for direct=%t: %v", direct, err)
		}
	}
}
