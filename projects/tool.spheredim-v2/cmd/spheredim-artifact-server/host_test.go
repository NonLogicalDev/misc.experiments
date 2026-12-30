package main_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
)

func TestImplementation(t *testing.T) {
	fd, err := strconv.Atoi(os.Getenv("SPHEREDIM_LISTEN_FD"))
	if err != nil {
		t.Skip("subprocess helper")
	}
	f := os.NewFile(uintptr(fd), "listener")
	ln, err := net.FileListener(f)
	if err != nil || ln.Addr().Network() != "unix" || os.Getenv("PARENT_ONLY") != "" {
		t.Fatal("invalid child environment", err)
	}
	f.Close()
	name := os.Args[len(os.Args)-1]
	http.Serve(ln, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_spheredim/ready" {
			if name == "broken" {
				http.Error(w, "not ready", 503)
				return
			}
			w.WriteHeader(204)
			return
		}
		if r.URL.Path == "/exit" {
			os.Exit(2)
		}
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			http.Error(w, "credential leak", 500)
			return
		}
		fmt.Fprint(w, name+" "+r.RequestURI+" "+r.Header.Get("Range"))
	}))
}

// Exercise the installed protocol through a project API and actual child
// executables. The test has no access to the proxy's routing or process state.
func TestMachineHost(t *testing.T) {
	t.Setenv("PARENT_ONLY", "test")
	dir := t.TempDir()
	bin := filepath.Join(dir, "spheredim-artifact-server")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, out)
	}
	root := filepath.Join(dir, "project")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	h, err := (server.Options{Project: root}).Handler()
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(h)
	defer api.Close()
	client := api.Client()
	client.Timeout = 3 * time.Second
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	child := func(name string) map[string]any {
		return map[string]any{"name": name, "argv": []string{exe, "-test.run=^TestImplementation$", "--", name}}
	}
	config := filepath.Join(dir, "server.json")
	run := func(items ...map[string]any) *exec.Cmd {
		t.Helper()
		data, err := json.Marshal(map[string]any{"implementations": items})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(config, data, 0600); err != nil {
			t.Fatal(err)
		}
		return exec.CommandContext(ctx, bin, config, "--server", api.URL, "--id", "trip", "--description", "Local scans", "--force")
	}
	registered := func() bool {
		t.Helper()
		resp, err := client.Get(api.URL + "/api/artifact-servers")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var names []string
		if err := json.NewDecoder(resp.Body).Decode(&names); err != nil {
			t.Fatal(err)
		}
		return len(names) > 0
	}
	files, usd, local := child("files"), child("usd"), child("cache")
	files["services"] = []string{"example.Files"}
	usd["operations"] = []string{"stage.usda"}
	usd["services"] = []string{"example.USD"}
	local["prefix"] = "local"
	local["services"] = []string{"example.Files"}
	broken, duplicate, invalid, conflict := child("broken"), child("duplicate"), child("invalid"), child("conflict")
	broken["prefix"] = "secondary"
	duplicate["services"] = []string{"example.Files"}
	duplicate["operations"] = []string{}
	invalid["prefix"] = "../local"
	for _, bad := range []map[string]any{broken, duplicate, invalid, conflict} {
		if err := run(files, bad).Run(); err == nil || registered() || ctx.Err() != nil {
			t.Fatal("invalid configuration was published or did not exit", err)
		}
	}
	rpc := child("rpc")
	rpc["services"], rpc["operations"] = []string{"example.Info"}, []string{}
	cmd := run(files, usd, local, rpc)
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			cancel()
			cmd.Wait()
		}
	}()
	for !registered() {
		select {
		case <-ctx.Done():
			t.Fatal("no registration")
		case <-time.After(20 * time.Millisecond):
		}
	}
	// The legacy alias must identify the same live server as --id.
	duplicateID := exec.CommandContext(ctx, bin, config, "--server", api.URL, "--name", "trip")
	if output, err := duplicateID.CombinedOutput(); err == nil || !strings.Contains(string(output), "owns this ID") {
		t.Fatalf("expected a registration conflict for --name trip: %v %s", err, output)
	}
	checkPublicRoutes(t, api)
	base := api.URL + "/api/resources/trip/"
	for path, want := range map[string]string{
		"x/model.usdz":                    "files /x/model.usdz bytes=4-8",
		"x/model.usdz/stage.usda":         "usd /x/model.usdz/stage.usda bytes=4-8",
		"local/tile.bin":                  "cache /tile.bin bytes=4-8",
		"locals/tile.bin":                 "files /locals/tile.bin bytes=4-8",
		"rpc/example.Files/Inspect":       "files /example.Files/Inspect bytes=4-8",
		"local/rpc/example.Files/Inspect": "cache /example.Files/Inspect bytes=4-8",
		"rpc/example.USD/GetPrim":         "usd /example.USD/GetPrim bytes=4-8",
		"rpc/example.Info/Read":           "rpc /example.Info/Read bytes=4-8",
	} {
		method := "GET"
		if strings.Contains(path, "rpc/") {
			method = "POST"
		}
		req, _ := http.NewRequestWithContext(ctx, method, base+path, nil)
		req.Header.Set("Cookie", "hidden")
		req.Header.Set("Authorization", "hidden")
		req.Header.Set("Range", "bytes=4-8")
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil || res.StatusCode != 200 || string(b) != want {
			t.Errorf("%s: %d %q", path, res.StatusCode, b)
		}
	}
	for _, path := range []string{"_spheredim/ready", "local/_spheredim/ready", "x%2fy", "rpc/unknown/Read"} {
		res, err := client.Get(base + path)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 404 {
			t.Errorf("accepted %s", path)
		}
	}
	res, err := client.Get(base + "exit")
	if err == nil {
		res.Body.Close()
	}
	if err := cmd.Wait(); err == nil || ctx.Err() != nil || registered() {
		t.Fatal("failed child did not withdraw proxy", err)
	}
}

func checkPublicRoutes(t *testing.T, api *httptest.Server) {
	t.Helper()
	req, err := http.NewRequest("POST", api.URL+"/api/rpc/spheredim.rpc.v1.ArtifactRegistry/List", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Connect-Protocol-Version", "1")
	res, err := api.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	var list pb.ListOut
	if err != nil || res.StatusCode != 200 || protojson.Unmarshal(data, &list) != nil || len(list.Servers) != 1 || len(list.Names) != 1 {
		t.Fatalf("unexpected registry response: %d %s (%v)", res.StatusCode, data, err)
	}
	s := list.Servers[0]
	if list.Names[0] != "trip" || s.Id != "trip" || s.Description != "Local scans" || !strings.HasPrefix(s.Endpoint, "127.0.0.1:") ||
		s.ExpiresAt.AsTime().Sub(s.RenewedAt.AsTime()) != 30*time.Second {
		t.Fatalf("incorrect registration: %s", data)
	}
	want := map[string]*pb.ArtifactImplementation{
		"files": {Name: "files", Services: []string{"example.Files"}, DefaultReader: true},
		"cache": {Name: "cache", Prefix: "local", Services: []string{"example.Files"}, DefaultReader: true},
		"usd":   {Name: "usd", Services: []string{"example.USD"}, Operations: []string{"stage.usda"}},
		"rpc":   {Name: "rpc", Services: []string{"example.Info"}},
	}
	for _, got := range s.Implementations {
		if !proto.Equal(got, want[got.Name]) {
			t.Fatalf("unexpected route: %v", got)
		}
		delete(want, got.Name)
	}
	if len(want) != 0 {
		t.Fatalf("missing routes: %v", want)
	}
}
