// Package server exposes read-only project snapshots and streams viewer assets.
package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

// Handler serves the latest published state without reopening the viewer.
// The project package resolves artifact IDs. Named viewers live under /viewers/.
func Handler(root, web string, viewers ...string) (http.Handler, error) {
	return HandlerForMachine(root, web, "", viewers...)
}

// HandlerForMachine lets the operator advertise a reachable machine name even
// when the server is reached through localhost or a forwarding proxy.
func HandlerForMachine(root, web, machine string, viewers ...string) (http.Handler, error) {
	if machine == "" {
		var err error
		machine, err = os.Hostname()
		if err != nil {
			return nil, err
		}
	}
	api := http.NewServeMux()
	api.HandleFunc("GET /api/locations/{id}", func(w http.ResponseWriter, r *http.Request) {
		path, err := project.AssetPath(root, r.PathValue("id"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"machine": machine, "path": path})
	})
	api.HandleFunc("GET /api/project", snapshot(root, project.JSON))
	api.HandleFunc("GET /api/attempts", snapshot(root, project.Attempts))
	api.HandleFunc("GET /api/references/{id}/{index}", reference(root))
	api.HandleFunc("GET /api/assets/{id}", stream(root, project.AssetPath, "application/octet-stream"))
	api.HandleFunc("GET /api/logs/{id}", stream(root, project.LogPath, "text/plain; charset=utf-8"))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		api.ServeHTTP(w, r)
	})
	if err := mountViewers(mux, viewers); err != nil {
		return nil, err
	}
	if web != "" {
		viewer, err := viewerFiles(web)
		if err != nil {
			return nil, err
		}
		mux.Handle("GET /", viewer)
	}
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
	return nil
}

func snapshot(root string, read func(string) ([]byte, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		data, err := read(root)
		if err != nil {
			http.Error(w, "Could not read project state", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(data)
	}
}

func stream(root string, resolve func(string, string) (string, error), mime string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path, err := resolve(root, r.PathValue("id"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		file, err := os.Open(path)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		// ServeContent handles HEAD, byte ranges and suffix reads for log tails.
		w.Header().Set("Content-Type", mime)
		http.ServeContent(w, r, info.Name(), info.ModTime(), file)
	}
}
