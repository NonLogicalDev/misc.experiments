package server

import (
	"encoding/json"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func TestReadOnlyRoutes(t *testing.T) {
	web := t.TempDir()
	if err := os.WriteFile(filepath.Join(web, "index.html"), []byte("viewer"), 0600); err != nil {
		t.Fatal(err)
	}
	handler, err := Handler(t.TempDir(), web)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		method, path string
		code         int
	}{
		{"GET", "/", http.StatusOK},
		{"GET", "/api/assets/missing", http.StatusNotFound},
		{"GET", "/api/locations/missing", http.StatusNotFound},
		{"GET", "/api/logs/missing", http.StatusNotFound},
		{"POST", "/api/project", http.StatusMethodNotAllowed},
		{"PUT", "/api/assets/file", http.StatusMethodNotAllowed},
	} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if rec.Code != tc.code {
			t.Errorf("%s %s: status %d, want %d", tc.method, tc.path, rec.Code, tc.code)
		}
		if tc.code == http.StatusNotFound && rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("Missing results must be retried after publication: %s", tc.path)
		}
	}
}

func TestStreamRanges(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "file"), []byte("abcdef"), 0600); err != nil {
		t.Fatal(err)
	}
	handler := newRegistry("").stream(root, func(dir, id string) (string, error) {
		return filepath.Join(dir, id), nil
	}, "application/octet-stream")
	for _, tc := range []struct {
		request, contentRange, body string
	}{
		{"bytes=1-3", "bytes 1-3/6", "bcd"},
		{"bytes=-2", "bytes 4-5/6", "ef"},
	} {
		req := httptest.NewRequest("GET", "/api/assets/file", nil)
		req.SetPathValue("id", "file")
		req.Header.Set("Range", tc.request)
		rec := httptest.NewRecorder()
		handler(rec, req)
		contentRange := rec.Header().Get("Content-Range")
		if rec.Code != http.StatusPartialContent || contentRange != tc.contentRange || rec.Body.String() != tc.body {
			t.Errorf("%s: status %d, headers %v, body %q", tc.request, rec.Code, rec.Header(), rec.Body.String())
		}
	}
}

func TestUSDAssetHeadersAndRanges(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "scene")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	handler, err := Handler(root, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, contentType string
		inline            bool
	}{
		{"porch model.usdz", "model/vnd.usdz+zip", true},
		{"Дача.USDZ", "model/vnd.usdz+zip", true},
		{"porch.usda", "model/vnd.usda", false},
		{"porch.usdz.zip", "application/octet-stream", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(dir, tc.name)
			if err := os.WriteFile(path, []byte("abcdef"+tc.name), 0600); err != nil {
				t.Fatal(err)
			}
			id, err := project.AddAsset(root, path, "application/octet-stream")
			if err != nil {
				t.Fatal(err)
			}
			resolved, err := project.AssetPath(root, id)
			if err != nil {
				t.Fatal(err)
			}
			for _, method := range []string{"HEAD", "GET"} {
				req := httptest.NewRequest(method, "/api/assets/"+id, nil)
				if method == "GET" {
					req.Header.Set("Range", "bytes=1-3")
				}
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, req)
				h := rec.Header()
				if h.Get("Content-Type") != tc.contentType || h.Get("Accept-Ranges") != "bytes" {
					t.Errorf("%s: unexpected response headers %v", method, h)
				}
				if cd := h.Get("Content-Disposition"); tc.inline {
					kind, params, err := mime.ParseMediaType(cd)
					if err != nil || kind != "inline" || params["filename"] != filepath.Base(resolved) {
						t.Errorf("%s: unexpected disposition %q", method, cd)
					}
				} else if cd != "" {
					t.Errorf("%s: unexpected disposition %q", method, cd)
				}
				if method == "HEAD" && (rec.Code != http.StatusOK || rec.Body.Len() != 0) {
					t.Errorf("HEAD: status %d, body %q", rec.Code, rec.Body.String())
				}
				if method == "GET" && (rec.Code != http.StatusPartialContent || rec.Body.String() != "bcd") {
					t.Errorf("GET: status %d, body %q", rec.Code, rec.Body.String())
				}
			}
		})
	}
}

func TestLocationFollowsLocalProject(t *testing.T) {
	root := filepath.Join(t.TempDir(), "scene")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	handler, err := HandlerForMachine(root, nil, "worker.test")
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "http://localhost/api/locations/points", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var got map[string]string
	if err = json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want, err := project.AssetPath(root, "points")
	if err != nil || got["machine"] != "worker.test" || got["path"] != want {
		t.Fatalf("%v want worker.test %v: %v", got, want, err)
	}
}

func TestExpiredEndpointsAndRestoredImport(t *testing.T) {
	root := filepath.Join(t.TempDir(), "scene")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	handler, err := Handler(root, "")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "example")
	if err := os.WriteFile(path, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	id, err := project.AddAsset(root, path, "text/plain")
	if err != nil {
		t.Fatal(err)
	}
	impact := httptest.NewRecorder()
	handler.ServeHTTP(impact, httptest.NewRequest("GET", "/api/impact/"+id, nil))
	var usage project.ArtifactImpact
	if err := json.Unmarshal(impact.Body.Bytes(), &usage); err != nil || usage.ID != id || usage.Bytes != 8 || len(usage.Blockers) != 1 {
		t.Fatal(usage, err)
	}
	for _, action := range []string{"expire", "gc"} {
		if _, err := project.Cleanup(root, project.CleanupOptions{Action: action, Apply: true, IDs: []string{id}, IncludeImports: true}); err != nil {
			t.Fatal(err)
		}
		for _, route := range []string{"locations/" + id, "assets/" + id, "references/" + id + "/0"} {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest("GET", "/api/"+route, nil))
			if rec.Code != http.StatusGone {
				t.Fatalf("%s %s: %d", action, route, rec.Code)
			}
		}
	}
	if got, err := project.AddAsset(root, path, "text/plain"); err != nil || got != id {
		t.Fatal(got, err)
	}
	if _, err := project.AssetPath(root, id); err != nil {
		t.Fatal(err)
	}
}
