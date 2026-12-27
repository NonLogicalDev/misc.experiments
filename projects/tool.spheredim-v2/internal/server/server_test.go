package server

import (
	"encoding/json"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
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
	handler := stream(root, func(dir, id string) (string, error) {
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

func TestLocationFollowsLocalProject(t *testing.T) {
	root := filepath.Join(t.TempDir(), "scene")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	handler, err := HandlerForMachine(root, "", "worker.test")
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
	want, err := filepath.EvalSymlinks(filepath.Join(root, "assets", "points"))
	if err != nil || got["machine"] != "worker.test" || got["path"] != want {
		t.Fatalf("%v want worker.test %v: %v", got, want, err)
	}
}
