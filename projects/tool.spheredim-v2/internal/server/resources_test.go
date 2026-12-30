package server_test

import (
	"bytes"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	services "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1/proto_rpc_v1connect"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	server "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
)

func withToken(t *testing.T, o server.Options, token string) (http.Handler, error) {
	t.Helper()
	o.ArtifactTokenFile = filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(o.ArtifactTokenFile, []byte(token), 0600); err != nil {
		t.Fatal(err)
	}
	return o.Handler()
}
func TestArtifactToken(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	path := t.TempDir() + "/token"
	for _, invalid := range []string{"", "too short", strings.Repeat("a b", 20)} {
		if err := os.WriteFile(path, []byte(invalid), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := (server.Options{Project: root, Flags: server.Flags{ArtifactTokenFile: path}}).Handler(); err == nil {
			t.Error("accepted invalid token")
		}
	}
}

func TestArtifactServerExpiry(t *testing.T) {
	if testing.Short() {
		t.Skip("waits for real registration expiry")
	}
	t.Parallel()
	h, token := registrationFixture(t)
	srv := httptest.NewServer(h)
	defer srv.Close()
	c := services.NewArtifactRegistryClient(srv.Client(), srv.URL+"/api/rpc")
	req := connect.NewRequest(&pb.RegisterIn{Name: "expiry", Instance: strings.Repeat("b", 32), Port: 12345})
	req.Header().Set("Authorization", "Bearer "+token)
	lease, err := c.Register(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	check := func(n int) {
		list, err := c.List(t.Context(), connect.NewRequest(&pb.ListIn{}))
		if err != nil || len(list.Msg.Names) != n {
			t.Fatalf("expected %d active registrations: %v %v", n, list, err)
		}
	}
	check(1)
	time.Sleep(time.Duration(lease.Msg.TtlMillis) * time.Millisecond)
	check(0)
}

func TestResourceProviders(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("provider received browser credentials")
		}
		w.Header().Set("Set-Cookie", "session=unsafe")
		w.Header().Set("X-Test-Request", r.Method+" "+r.RequestURI)
		if strings.HasSuffix(r.URL.Path, "/redirect") {
			http.Redirect(w, r, "/other", http.StatusFound)
			return
		}
		w.Header().Set("ETag", `"v1"`)
		http.ServeContent(w, r, "tile.bin", time.Time{}, strings.NewReader("abcdef"))
	}))
	defer upstream.Close()
	initProject := func(id string) string {
		root := filepath.Join(t.TempDir(), id)
		if err := project.Init("../../examples/"+id, root); err != nil {
			t.Fatal(err)
		}
		return root
	}
	opts := server.Options{Project: initProject("walk"), Flags: server.Flags{Also: []string{initProject("photos")}}}
	unconfigured, err := opts.Handler()
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	unconfigured.ServeHTTP(rec, httptest.NewRequest("GET", "/api/resources/tiles/a", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unconfigured route: %d", rec.Code)
	}
	token := strings.Repeat("a", 32)
	h, err := withToken(t, opts, token)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"tiles", "layers"} {
		body := registrationBody(t, name, upstream.Listener.Addr().(*net.TCPAddr).Port, strings.Repeat("b", 32))
		req := httptest.NewRequest("POST", "/api/rpc/spheredim.rpc.v1.ArtifactRegistry/Register", bytes.NewReader(body))
		req.RemoteAddr = "127.0.0.1:45678"
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/proto")
		req.Header.Set("Connect-Protocol-Version", "1")
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != 200 {
			t.Fatal(res.Code, res.Body.String())
		}
	}
	for _, tc := range []struct {
		method, path, target string
		code                 int
	}{
		{"GET", "/api/resources/tiles/a%20b/17.bin?lod=2&x=a%2Bb", "GET /a%20b/17.bin?lod=2&x=a%2Bb", 206},
		{"HEAD", "/projects/photos/api/resources/layers/scene.usda", "HEAD /scene.usda", 200},
		{"GET", "/projects/walk/api/resources/tiles/a", "GET /a", 304},
		{"GET", "/api/resources/tiles/redirect", "", 502},
		{"POST", "/api/resources/tiles/a", "", 405},
		{"GET", "/projects/other/api/resources/tiles/a", "", 404},
		{"GET", "/api/resources/unknown/a", "", 404},
		{"GET", "/api/resources/tiles/%2e%2e/other", "", 404},
		{"GET", "/api/resources/tiles/dir%2fother", "", 404},
		{"GET", "/api/resources/tiles/%252e%252e/other", "", 404},
		{"GET", "/api/resources/tiles/loop", "", 508},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set("Authorization", "Bearer secret")
		req.Header.Set("Cookie", "private=1")
		switch tc.code {
		case 206:
			req.Header.Set("Range", "bytes=1-3")
		case 304:
			req.Header.Set("If-None-Match", `"v1"`)
		case 508:
			req.Header.Set("X-SphereDim-Resource-Provider", "1")
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.code || rec.Header().Get("X-Test-Request") != tc.target {
			t.Errorf("%s %s: got %d, headers %v, want %d %q", tc.method, tc.path, rec.Code, rec.Header(), tc.code, tc.target)
		}
		if rec.Header().Get("Set-Cookie") != "" || rec.Header().Get("Location") != "" {
			t.Errorf("unsafe response headers: %v", rec.Header())
		}
		if tc.code == 206 && (rec.Body.String() != "bcd" || rec.Header().Get("Content-Range") != "bytes 1-3/6") {
			t.Errorf("range response: %v %q", rec.Header(), rec.Body.String())
		}
		if tc.method == "HEAD" && (rec.Body.Len() != 0 || rec.Header().Get("Content-Length") != "6") {
			t.Errorf("HEAD response: %v %q", rec.Header(), rec.Body.String())
		}
	}
	if got := calls.Load(); got != 4 {
		t.Fatalf("provider received %d requests, want 4", got)
	}
}

func TestLogicalLocationServesRegisteredFile(t *testing.T) {
	dir := t.TempDir()
	data := []byte(`{"id":"example","artifacts":[{"id":"scan","locations":["resource:survey/raw/scan.bin"]}]}`)
	if err := os.WriteFile(filepath.Join(dir, "project.proto.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(dir, "project")
	if err := project.Init(dir, root); err != nil {
		t.Fatal(err)
	}
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/raw/scan.bin" {
			t.Errorf("wrong path %s", r.URL.Path)
		}
		w.Header().Set("Link", `<scan.bin/inspect>; rel="describedby"`)
		http.ServeContent(w, r, "scan.bin", time.Time{}, strings.NewReader("abcdef"))
	}))
	defer service.Close()
	token := strings.Repeat("a", 32)
	handler, err := withToken(t, server.Options{Project: root}, token)
	if err != nil {
		t.Fatal(err)
	}
	read := func(status int) {
		t.Helper()
		req := httptest.NewRequest("GET", "/api/assets/scan", nil)
		req.Header.Set("Range", "bytes=1-3")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != status || status == 206 && (w.Body.String() != "bcd" || w.Header().Get("Link") != "") {
			t.Fatalf("got %d %v %s", w.Code, w.Header(), w.Body.String())
		}
	}
	read(404)
	srv := httptest.NewServer(handler)
	defer srv.Close()
	projects := services.NewProjectServiceClient(srv.Client(), srv.URL+"/api/rpc")
	where, err := projects.GetLocation(t.Context(), connect.NewRequest(&pb.GetLocationIn{Id: "scan"}))
	if err != nil || where.Msg.Resource != "resource:survey/raw/scan.bin" || where.Msg.Path != "" {
		t.Fatalf("provider location while offline: %v %v", where, err)
	}
	c := services.NewArtifactRegistryClient(srv.Client(), srv.URL+"/api/rpc")
	port := uint32(service.Listener.Addr().(*net.TCPAddr).Port)
	id := strings.Repeat("b", 32)
	start := connect.NewRequest(&pb.RegisterIn{Name: "survey", Port: port, Instance: id})
	start.Header().Set("Authorization", "Bearer "+token)
	if _, err := c.Register(t.Context(), start); err != nil {
		t.Fatal(err)
	}
	read(206)
	stop := connect.NewRequest(&pb.UnregisterIn{Name: "survey", Port: port, Instance: id})
	stop.Header().Set("Authorization", "Bearer "+token)
	if _, err := c.Unregister(t.Context(), stop); err != nil {
		t.Fatal(err)
	}
	read(404)
}
