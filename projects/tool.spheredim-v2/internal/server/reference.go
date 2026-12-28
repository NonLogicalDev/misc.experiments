package server

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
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
			unavailable(w, r, err)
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
	raw, err := io.ReadAll(io.LimitReader(file, 32<<20))
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, &track); err != nil {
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
	if name == "" {
		// A packaged rig can be a byte-identical copy of a source track.
		// An index is only safe to reuse if the entire track matches.
		source := fmt.Sprintf("sha256-%x", sha256.Sum256(raw))
		if source != id {
			if _, err := project.Locate(root, p, source); err != nil {
				return nil, err
			}
			photo, err := os.OpenInRoot(root, filepath.Join("references", source, strconv.Itoa(index)+".jpg"))
			if err != nil {
				return nil, err
			}
			defer photo.Close()
			return readPhoto(photo)
		}
	}
	if !project.ValidID(name) {
		return nil, os.ErrNotExist
	}
	archive, err := referenceArchive(root, p, id)
	if err != nil {
		return nil, err
	}
	return colmapPhoto(root, p, archive, name)
}

// A refined track can point to the original photographs through several
// solves. Follow only the actual producer, never a sibling with similar names.
func referenceArchive(root string, p *proto_project_v1.Project, id string) (string, error) {
	seen := map[string]bool{}
	for id != "" && !seen[id] {
		seen[id] = true
		var parent string
		for _, cp := range p.Checkpoints {
			if cp.Outputs["poses"] != id {
				continue
			}
			if archive := cp.Outputs["colmap"]; archive != "" {
				return archive, nil
			}
			for _, origin := range cp.Origins {
				rec, err := project.Attempt(root, origin.AttemptId)
				if err != nil || rec.GetState().GetOutputs()["poses"] != id {
					continue
				}
				if archive := rec.Inputs["colmap"]; archive != "" {
					return archive, nil
				}
				parent = rec.Inputs["poses"]
			}
		}
		if parent != "" {
			if _, err := project.Locate(root, p, parent); err != nil {
				return "", err
			}
		}
		id = parent
	}
	return "", os.ErrNotExist
}

func colmapPhoto(root string, p *proto_project_v1.Project, id, name string) ([]byte, error) {
	path, err := project.Locate(root, p, id)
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

func readPhoto(r io.Reader) ([]byte, error) {
	const limit = 16 << 20
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if len(data) > limit {
		return nil, os.ErrInvalid
	}
	return data, err
}
