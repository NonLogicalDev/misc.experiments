package main

import (
	"archive/zip"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func viewerZip(t *testing.T, files map[string]string) string {
	t.Helper()
	name := filepath.Join(t.TempDir(), "viewer.zip")
	out, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	archive := zip.NewWriter(out)
	for path, text := range files {
		w, err := archive.Create(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(text)); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
	return name
}

func TestViewerZip(t *testing.T) {
	const wasm = "\x00asm\x01\x00\x00\x00"
	web := viewerZip(t, map[string]string{
		"index.html":         "viewer",
		"gpu/view.wasm":      wasm,
		"api/assets/missing": "shadowed",
	})
	handler, err := testUI(web)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		method, path, byteRange string
		code                    int
		want                    string
	}{
		{"GET", "/", "", http.StatusOK, "viewer"},
		{"GET", "/gpu/view.wasm", "", http.StatusOK, wasm},
		{"HEAD", "/gpu/view.wasm", "", http.StatusOK, ""},
		{"GET", "/gpu/view.wasm", "bytes=1-3", http.StatusPartialContent, "asm"},
		{"GET", "/api/assets/missing", "", http.StatusNotFound, "404 page not found\n"},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		if tc.byteRange != "" {
			req.Header.Set("Range", tc.byteRange)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != tc.code || rec.Body.String() != tc.want {
			t.Errorf("%s %s: got %d %q", tc.method, tc.path, rec.Code, rec.Body.String())
		}
		if tc.path == "/gpu/view.wasm" && rec.Header().Get("Content-Type") != "application/wasm" {
			t.Errorf("wrong MIME type for WASM: %v", rec.Header())
		}
	}
}

func TestViewerZipRequiresRootIndex(t *testing.T) {
	web := viewerZip(t, map[string]string{"dist/index.html": "nested"})
	if _, err := testUI(web); err == nil {
		t.Fatal("accepted nested index without root index.html")
	}
}

func TestMountViewers(t *testing.T) {
	web := viewerZip(t, map[string]string{
		"index.html":                 "workspace",
		"viewers/unknown/index.html": "must not leak",
	})
	zipViewer := viewerZip(t, map[string]string{
		"index.html":         "images",
		"gpu/view.wasm":      "module",
		"api/assets/missing": "unused",
	})
	dir := filepath.Join(t.TempDir(), "tool=diagnostic")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("diagnostic"), 0600); err != nil {
		t.Fatal(err)
	}
	handler, err := testUI(web, "photos="+zipViewer, "gpu-debug="+dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		path   string
		status int
		body   string
	}{
		{"/", http.StatusOK, "workspace"},
		{"/viewers/photos/", http.StatusOK, "images"},
		{"/viewers/photos/gpu/view.wasm", http.StatusOK, "module"},
		{"/viewers/gpu-debug/", http.StatusOK, "diagnostic"},
		{"/viewers/thumbnails/manifest.json", http.StatusOK, "{}"},
		{"/viewers/unknown/", http.StatusNotFound, ""},
		{"/viewers/unknown/index.html", http.StatusNotFound, ""},
		{"/api/assets/missing", http.StatusNotFound, ""},
	} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest("GET", tc.path, nil))
		if rec.Code != tc.status || (tc.status == http.StatusOK && rec.Body.String() != tc.body) {
			t.Errorf("%s: got %d %q", tc.path, rec.Code, rec.Body.String())
		}
	}
}

func TestRejectInvalidViewerBindings(t *testing.T) {
	bundle := viewerZip(t, map[string]string{"index.html": "viewer"})
	root := t.TempDir()
	for _, binding := range []string{
		"unbound", "=" + bundle, "empty=", "none=  ", "bad/name=" + bundle, "../=" + bundle,
		"{name}=" + bundle, "duplicate=" + bundle, "missing=" + filepath.Join(root, "absent"),
	} {
		if _, err := testUI(bundle, "duplicate="+bundle, binding); err == nil {
			t.Errorf("accepted invalid binding %q", binding)
		}
	}
}

func testUI(path string, bindings ...string) (http.Handler, error) {
	viewer, err := viewerFiles(path)
	if err != nil {
		return nil, err
	}
	return viewerHandler(http.NotFoundHandler(), viewer, bindings...)
}
