package server

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func TestViewerSelection(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	files := fstest.MapFS{
		"index.html":    {Data: []byte("embedded")},
		"assets/app.js": {Data: []byte("app")},
	}
	override := t.TempDir()
	if err := os.WriteFile(filepath.Join(override, "index.html"), []byte("custom"), 0600); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct{ web, path, want string }{
		{"", "/", "embedded"},
		{"", "/projects/walk/", "embedded"},
		{"", "/projects/walk/assets/app.js", "app"},
		{"", "/api/project", "walk"},
		{override, "/", "custom"},
		{override, "/projects/walk/", "custom"},
		{override, "/api/project", "walk"},
	} {
		handler, err := (Options{Project: root, Flags: Flags{Web: tc.web}}).handler(files)
		if err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest("GET", tc.path, nil))
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), tc.want) {
			t.Errorf("GET %s wanted %q, got status %d", tc.path, tc.want, rec.Code)
		}
	}
}
