package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

// Camera indices are zero-based offsets in cameraPoses. A source frame number
// can skip many frames and is not interchangeable with a timeline index.
func reference(root string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		index, err := strconv.Atoi(r.PathValue("index"))
		if err != nil || index < 0 || !project.ValidID(id) {
			http.NotFound(w, r)
			return
		}
		data, err := referenceJPEG(root, id, index)
		if err != nil || http.DetectContentType(data) != "image/jpeg" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Cache-Control", "private, max-age=300")
		http.ServeContent(w, r, "reference.jpg", time.Time{}, bytes.NewReader(data))
	}
}

func referenceJPEG(root, id string, index int) ([]byte, error) {
	p, err := project.Load(root)
	if err != nil {
		return nil, err
	}
	path, err := project.Locate(root, p, id)
	if err != nil {
		return nil, err
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var track struct {
		CameraPoses []struct{ Name string }
	}
	if err := json.NewDecoder(io.LimitReader(file, 32<<20)).Decode(&track); err != nil {
		return nil, err
	}
	if index >= len(track.CameraPoses) {
		return nil, os.ErrNotExist
	}

	// A rig can provide a precomputed preview of its physical lens pair.
	// Keep sidecar lookups inside the project, including through symlinks.
	rel := filepath.Join("references", id, strconv.Itoa(index)+".jpg")
	if photo, err := os.OpenInRoot(root, rel); err == nil {
		defer photo.Close()
		return readPhoto(photo)
	}

	// Photographs already exist in the COLMAP archive. Look up the exact
	// image name from this camera's checkpoint without extracting the ZIP.
	name := track.CameraPoses[index].Name
	if !project.ValidID(name) {
		return nil, os.ErrNotExist
	}
	return colmapPhoto(root, p, id, name)
}

func colmapPhoto(root string, p *proto_project_v1.Project, cameraID, name string) ([]byte, error) {
	for _, cp := range p.Checkpoints {
		if cp.Outputs["poses"] != cameraID || cp.Outputs["colmap"] == "" {
			continue
		}
		path, err := project.Locate(root, p, cp.Outputs["colmap"])
		if err != nil {
			return nil, err
		}
		archive, err := zip.OpenReader(path)
		if err != nil {
			return nil, err
		}
		defer archive.Close()
		photo, err := archive.Open("images/" + name)
		if err != nil {
			return nil, err
		}
		defer photo.Close()
		return readPhoto(photo)
	}
	return nil, os.ErrNotExist
}

func readPhoto(r io.Reader) ([]byte, error) {
	const limit = 16 << 20
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if len(data) > limit {
		return nil, os.ErrInvalid
	}
	return data, err
}
