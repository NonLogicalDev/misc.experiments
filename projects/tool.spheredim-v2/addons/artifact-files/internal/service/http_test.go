package service_test

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"artifact-files/internal/service"
)

func TestManifest(t *testing.T) {
	dir := t.TempDir()
	write := func(name, data string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	write("original", "abcdef")
	file := write("manifest.json", `{"set/cloud.bin":{"file":"original","contentType":"image/png","artifactType":"org.example.v1/Cloud"}}`)
	h, err := service.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	check := func(method, path, byteRange string, code int, contains string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, "/"+path, nil)
		if byteRange != "" {
			r.Header.Set("Range", byteRange)
		}
		h.ServeHTTP(w, r)
		if w.Code != code || !strings.Contains(w.Body.String(), contains) {
			t.Fatalf("got %d %q for %s", w.Code, w.Body.String(), path)
		}
		return w
	}
	check("GET", "summary.json", "", 404, "")
	w := check("HEAD", "set/cloud.bin", "", 200, "")
	if w.Body.Len() != 0 || w.Header().Get("Content-Length") != "6" || w.Header().Get("Content-Type") != "image/png" ||
		w.Header().Get("X-SphereDim-Artifact-Type") != "org.example.v1/Cloud" {
		t.Fatal(w.Header())
	}
	if w := check("GET", "set/cloud.bin", "bytes=1-3", 206, "bcd"); w.Body.Len() != 3 {
		t.Fatal("range overflow")
	}
	check("GET", "set/cloud.bin", "bytes=8-", 416, "")
	check("GET", "set/cloud.bin/inspect", "", 404, "")
	check("POST", "set/cloud.bin", "", 405, "")
	for _, key := range []string{"original", "set%2fcloud.bin", "set/../original", "manifest.json", "set/cloud.bin/other"} {
		check("GET", key, "", 404, "")
	}
	if err := os.Rename(write("next", `{"other":{"file":"original"}}`), file); err != nil {
		t.Fatal(err)
	}
	check("GET", "set/cloud.bin", "", 404, "")
	check("GET", "other", "", 200, "abcdef")
	write("manifest.json", "{")
	check("GET", "other", "", 503, "")
	for _, bad := range []string{`null`, `{}{}`, `{"x":{"file":"a","entyr":"oops"}}`, `{"x":{"file":"a","directory":"b"}}`,
		`{"x":{"directory":"d","entry":"f"}}`, `{"../x":{"file":"a"}}`,
		`{"a":{"file":"b","artifactType":"org.bad-/Foo"}}`, `{"a":{"file":"b","contentType":"a/b\r\nHeader: test"}}`} {
		if _, err := service.Open(write("bad.json", bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

// A file mapping grants access to its bytes, not scene composition or prim queries.
func TestStageAsFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "scene.usda"), []byte("#usda 1.0"), 0600); err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(dir, "files.json")
	if err := os.WriteFile(manifest, []byte(`{"scene.usda":{"file":"scene.usda"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	h, err := service.Open(manifest)
	if err != nil {
		t.Fatal(err)
	}
	for suffix, status := range map[string]int{"": 200, "/stage.usda": 404, "/prim.usda": 404} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/scene.usda"+suffix, nil))
		if w.Code != status || (suffix == "" && (w.Header().Get("Content-Type") != "model/vnd.usda" || w.Body.String() != "#usda 1.0")) {
			t.Errorf("scene.usda%s: %d %q", suffix, w.Code, w.Body)
		}
	}
}
