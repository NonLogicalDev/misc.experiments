package server

import (
	"archive/zip"
	"bytes"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func TestCameraReferences(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "scene")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	add := func(file, mediaType string) string {
		t.Helper()
		id, err := project.AddAsset(root, file, mediaType)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	track := func(poses string) string {
		t.Helper()
		file := filepath.Join(dir, "camera.json")
		if err := os.WriteFile(file, []byte(poses), 0600); err != nil {
			t.Fatal(err)
		}
		return add(file, "application/json")
	}
	photo := func(width int) []byte {
		t.Helper()
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, width, 4)), nil); err != nil {
			t.Fatal(err)
		}
		return buf.Bytes()
	}

	photos := track(`{"cameraPoses":[{"name":"first.jpg"},{"name":"frame_00042.jpg","sourceFrame":42},{"name":"../bad.jpg"}]}`)
	original := photo(10)
	archive := filepath.Join(dir, "capture.zip")
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	if err := z.AddFS(fstest.MapFS{
		"images/frame_00042.jpg": {Data: original},
		"images/first.jpg":       {Data: photo(20)},
		"bad.jpg":                {Data: photo(30)},
	}); err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(archive, buf.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	cp := &proto_project_v1.Checkpoint{
		Id:      "capture",
		Outputs: map[string]string{"poses": photos, "colmap": add(archive, "application/zip")},
	}
	if err := project.Publish(root, cp, nil); err != nil {
		t.Fatal(err)
	}

	// A solve may publish only refined poses. Reordering them must preserve
	// the exact source photo by name, regardless of subsequent repackaging.
	derive := func(id string, inputs map[string]string) string {
		t.Helper()
		poses := track(`{"run":"` + id + `","cameraPoses":[{"name":"frame_00042.jpg"}]}`)
		origin := &proto_project_v1.Origin{AttemptId: id}
		out := map[string]string{"poses": poses}
		rec := &proto_compute_v1.Receipt{State: &proto_compute_v1.AttemptState{Origin: origin, Outputs: out}, Inputs: inputs}
		if err := project.SaveReceipt(filepath.Join(root, "attempts", id), rec); err != nil {
			t.Fatal(err)
		}
		if err := project.Publish(root, &proto_project_v1.Checkpoint{Id: id, Origins: []*proto_project_v1.Origin{origin}, Outputs: out}, nil); err != nil {
			t.Fatal(err)
		}
		return poses
	}
	refined := derive("fit", map[string]string{"colmap": cp.Outputs["colmap"]})
	repacked := derive("repack", map[string]string{"poses": refined})
	unrelated := derive("unrelated", nil)

	rig := track(`{"cameraPoses":[{"sourceFrame":42,"lenses":[[],[]]},{"sourceFrame":60}]}`)
	folder := filepath.Join(root, "references", rig)
	if err := os.MkdirAll(folder, 0700); err != nil {
		t.Fatal(err)
	}
	pair := photo(40)
	if err := os.WriteFile(filepath.Join(folder, "0.jpg"), pair, 0600); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(dir, "outside.jpg")
	if err := os.WriteFile(other, photo(50), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, filepath.Join(folder, "1.jpg")); err != nil {
		t.Fatal(err)
	}

	handler, err := Handler(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		path string
		want []byte
	}{
		{photos + "/1", original},
		{refined + "/0", original},
		{repacked + "/0", original},
		{unrelated + "/0", nil},
		{rig + "/0", pair},
		{rig + "/1", nil},
		{photos + "/2", nil},
		{photos + "/42", nil},
		{rig + "/-1", nil},
		{rig + "/bad.jpg", nil},
		{"unknown/0", nil},
		{"points/0", nil},
	} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/references/"+tc.path, nil)
		handler.ServeHTTP(rec, req)
		if tc.want == nil {
			if rec.Code != http.StatusNotFound {
				t.Errorf("%s: wanted 404, got %d", tc.path, rec.Code)
			}
			continue
		}
		if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/jpeg" || !bytes.Equal(rec.Body.Bytes(), tc.want) {
			t.Errorf("%s: incorrect reference, status %d", tc.path, rec.Code)
		}
	}
}
