// Package server exposes read-only project snapshots and streams viewer assets.
package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

// Handler serves the latest published state without reopening the viewer.
// The project package resolves artifact IDs. Named viewers live under /viewers/.
func Handler(root, web string, viewers ...string) (http.Handler, error) {
	var viewer http.Handler
	if web != "" {
		var err error
		viewer, err = viewerFiles(web)
		if err != nil {
			return nil, err
		}
	}
	return HandlerForMachine(root, viewer, "", viewers...)
}

// HandlerForMachine lets the operator advertise a reachable machine name even
// when the server is reached through localhost or a forwarding proxy.
func HandlerForMachine(root string, viewer http.Handler, machine string, viewers ...string) (http.Handler, error) {
	return newRegistry("").handlerForMachine(root, viewer, machine, viewers...)
}

func (a *artifactRegistry) handlerForMachine(root string, viewer http.Handler, machine string, viewers ...string) (http.Handler, error) {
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
			unavailable(w, r, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"machine": machine, "path": path})
	})
	api.HandleFunc("GET /api/impact/{id}", func(w http.ResponseWriter, r *http.Request) {
		report, err := project.Cleanup(root, project.CleanupOptions{Action: "impact", IDs: []string{r.PathValue("id")}})
		if errors.Is(err, project.ErrUnknownArtifact) {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			http.Error(w, "Could not check artifact usage", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(report.Artifacts[0])
	})
	api.HandleFunc("GET /api/project", snapshot(root, project.JSON))
	api.HandleFunc("GET /api/attempts", snapshot(root, project.Attempts))
	api.HandleFunc("GET /api/references/{id}/{index}", reference(root))
	api.HandleFunc("GET /api/assets/{id}", a.stream(root, project.AssetPath, "application/octet-stream"))
	api.HandleFunc("GET /api/logs/{id}", a.stream(root, project.LogPath, "text/plain; charset=utf-8"))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		api.ServeHTTP(w, r)
	})
	if err := mountViewers(mux, viewers); err != nil {
		return nil, err
	}
	if viewer != nil {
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

func unavailable(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, project.ErrUnavailable) {
		http.Error(w, err.Error(), http.StatusGone)
		return
	}
	http.NotFound(w, r)
}

func (a *artifactRegistry) stream(root string, resolve func(string, string) (string, error), defaultType string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path, err := resolve(root, r.PathValue("id"))
		var ref *project.ResourceLocation
		if a.token != "" && errors.As(err, &ref) {
			r.SetPathValue("provider", ref.Provider)
			r.SetPathValue("resource", ref.Path)
			a.serve(w, r)
			return
		}
		if err != nil {
			unavailable(w, r, err)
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
		// Asset URLs contain opaque IDs. Quick Look needs the resolved USDZ filename.
		contentType := defaultType
		if defaultType == "application/octet-stream" {
			switch strings.ToLower(filepath.Ext(info.Name())) {
			case ".usdz":
				contentType = "model/vnd.usdz+zip"
				w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": info.Name()}))
			case ".usda":
				contentType = "model/vnd.usda"
			}
		}
		// ServeContent handles HEAD, byte ranges and suffix reads for log tails.
		w.Header().Set("Content-Type", contentType)
		http.ServeContent(w, r, info.Name(), info.ModTime(), file)
	}
}
