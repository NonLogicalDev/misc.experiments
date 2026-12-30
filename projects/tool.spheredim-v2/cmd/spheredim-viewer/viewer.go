package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func viewerFiles(web string) (http.Handler, error) {
	info, err := os.Stat(web)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return http.FileServer(http.Dir(web)), nil
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("expected a viewer directory or ZIP at %q", web)
	}
	archive, err := zip.OpenReader(web)
	if err != nil {
		return nil, fmt.Errorf("open viewer ZIP %q: %w", web, err)
	}
	defer archive.Close()

	// Inflate only the trusted UI bundle once. Each request gets its own
	// seekable reader. Project media and logs still stream directly from disk.
	files := make(map[string][]byte)
	for _, entry := range archive.File {
		if !entry.Mode().IsRegular() || !fs.ValidPath(entry.Name) {
			continue
		}
		data, err := fs.ReadFile(archive, entry.Name)
		if err != nil {
			return nil, fmt.Errorf("read viewer ZIP entry %q: %w", entry.Name, err)
		}
		files[entry.Name] = data
	}
	if _, ok := files["index.html"]; !ok {
		return nil, fmt.Errorf("viewer ZIP %q needs index.html at its root", web)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		data, ok := files[name]
		if !ok {
			http.NotFound(w, r)
			return
		}
		if path.Ext(name) == ".wasm" {
			w.Header().Set("Content-Type", "application/wasm")
		}
		http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
	}), nil
}

// Keep UI bundles and named viewers local, even when the API is remote.
func viewerHandler(api, viewer http.Handler, bindings ...string) (http.Handler, error) {
	pages := http.NewServeMux()
	if err := mountViewers(pages, bindings); err != nil {
		return nil, err
	}
	pages.Handle("GET /", viewer)
	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	mux.Handle("/projects/{id}/api/", api)
	mux.Handle("/projects/", http.NotFoundHandler())
	mux.HandleFunc("/projects/{id}/", func(w http.ResponseWriter, r *http.Request) {
		http.StripPrefix("/projects/"+r.PathValue("id"), pages).ServeHTTP(w, r)
	})
	mux.Handle("/", pages)
	return mux, nil
}

func mountViewers(mux *http.ServeMux, bindings []string) error {
	// Unknown names must not fall through to the main viewer.
	mux.Handle("GET /viewers/", http.NotFoundHandler())
	seen := make(map[string]bool)
	for _, binding := range bindings {
		name, path, ok := strings.Cut(binding, "=")
		if !ok || !project.ValidID(name) || strings.TrimSpace(path) == "" {
			return fmt.Errorf("invalid --viewer %q: expected name=path", binding)
		}
		if seen[name] {
			return fmt.Errorf("duplicate viewer name %q", name)
		}
		seen[name] = true
		viewer, err := viewerFiles(path)
		if err != nil {
			return fmt.Errorf("viewer %q: %w", name, err)
		}
		prefix := "/viewers/" + name
		mux.Handle("GET "+prefix+"/", http.StripPrefix(prefix, viewer))
	}
	if !seen["thumbnails"] {
		mux.HandleFunc("GET /viewers/thumbnails/manifest.json", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte("{}"))
		})
	}
	return nil
}
