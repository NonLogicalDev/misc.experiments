package service

import (
	"archive/zip"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	pb "artifact-files/gen/spheredim/files/v1"
	"artifact-files/internal/store"
)

func memberInfo(archive *zip.Reader) []*pb.InspectOut_Member {
	rows := make([]*pb.InspectOut_Member, 0, len(archive.File))
	seen := make(map[string]int)
	for _, item := range archive.File {
		if item.FileInfo().IsDir() {
			continue
		}
		row := &pb.InspectOut_Member{Name: item.Name}
		if i, duplicate := seen[item.Name]; duplicate {
			rows[i] = row
			continue
		}
		row.Bytes = &item.UncompressedSize64
		if store.Stored(item) {
			row.Href = "member?name=" + url.QueryEscape(item.Name)
		}
		seen[item.Name] = len(rows)
		rows = append(rows, row)
	}
	return rows
}

func serveOperation(w http.ResponseWriter, r *http.Request, file *os.File, key, entry, mime, kind, operation string) {
	ext := strings.ToLower(path.Ext(key))
	archive := entry == "" && (ext == ".zip" || ext == ".usdz")
	if operation == "member" {
		if !archive {
			http.NotFound(w, r)
			return
		}
		names := r.URL.Query()["name"]
		if len(names) != 1 || names[0] == "" {
			http.Error(w, "Expected one member name", 400)
			return
		}
		entry, mime, kind = names[0], store.ContentType(names[0]), ""
	}
	data, err := store.Section(file, entry)
	if err != nil {
		if operation == "member" {
			http.NotFound(w, r)
		} else {
			http.Error(w, "Resource unavailable", 503)
		}
		return
	}
	if operation == "" || operation == "member" {
		w.Header().Set("Content-Type", mime)
		w.Header().Set("Cache-Control", "no-store")
		if kind != "" {
			w.Header().Set("X-SphereDim-Artifact-Type", kind)
		}
		http.ServeContent(w, r, entry, time.Time{}, data)
		return
	}
	http.NotFound(w, r)
}
