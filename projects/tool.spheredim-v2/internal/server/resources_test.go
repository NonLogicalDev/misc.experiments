package server

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func TestArtifactToken(t *testing.T) {
	path := t.TempDir() + "/token"
	for _, invalid := range []string{"", "too short", strings.Repeat("a b", 20)} {
		if err := os.WriteFile(path, []byte(invalid), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := artifactToken(path); err == nil {
			t.Error("accepted invalid token")
		}
	}
}

func TestArtifactServerExpiry(t *testing.T) {
	now := time.Now()
	a := newRegistry("token")
	a.now = func() time.Time { return now }
	a.servers["tiles"] = lease{handler: http.NotFoundHandler(), expires: now.Add(leaseTTL)}
	if a.current("tiles").handler == nil {
		t.Fatal("missing live server")
	}
	now = now.Add(leaseTTL)
	if a.current("tiles").handler != nil || len(a.servers) != 0 {
		t.Fatal("expired server still routed")
	}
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
	opts := Options{Project: initProject("walk"), Flags: Flags{Also: []string{initProject("photos")}}}
	viewer := fstest.MapFS{"index.html": {Data: []byte("viewer")}}
	unconfigured, err := opts.handler(viewer)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	unconfigured.ServeHTTP(rec, httptest.NewRequest("GET", "/api/resources/tiles/a", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unconfigured route: %d", rec.Code)
	}
	token := strings.Repeat("a", 32)
	h, err := catalog([]string{opts.Project, opts.Also[0]}, http.FileServerFS(viewer), "", token)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/artifact-servers/tiles", "/api/artifact-servers/layers"} {
		body := fmt.Sprintf(`{"port":%d,"instance":"%s"}`, upstream.Listener.Addr().(*net.TCPAddr).Port, token)
		req := httptest.NewRequest("PUT", path, strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:45678"
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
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
	registry := newRegistry("test")
	handler, err := registry.handlerForMachine(root, nil, "test")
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
	registry.servers["survey"] = lease{handler: resourceProxy(uint16(service.Listener.Addr().(*net.TCPAddr).Port)), expires: time.Now().Add(leaseTTL)}
	read(206)
	delete(registry.servers, "survey")
	read(404)
}
