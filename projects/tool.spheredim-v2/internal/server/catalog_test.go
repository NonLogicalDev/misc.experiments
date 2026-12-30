package server

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func TestCatalog(t *testing.T) {
	var roots []string
	for _, id := range []string{"photos", "walk"} {
		root := filepath.Join(t.TempDir(), id)
		if err := project.Init("../../examples/"+id, root); err != nil {
			t.Fatal(err)
		}
		roots = append(roots, root)
	}
	if _, err := Catalog([]string{roots[0], roots[0]}, nil, ""); err == nil {
		t.Fatal("accepted duplicate ID")
	}
	mux, err := Catalog(roots, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	for path, code := range map[string]int{"/api/projects": 200, "/api/assets/cameras": 200, "/projects/walk/api/assets/cameras": 404, "/projects/walk/api/assets/points": 200, "/projects/unknown/api/project": 404, "/projects/photos/api/assets/points": 404} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		if rec.Code != code {
			t.Errorf("%s: %d", path, rec.Code)
		}
		if path == "/api/projects" {
			var items []entry
			if json.Unmarshal(rec.Body.Bytes(), &items) != nil || len(items) != 2 || items[1].URL != "/projects/walk/" {
				t.Fatal(rec.Body.String())
			}
		}
	}
}
