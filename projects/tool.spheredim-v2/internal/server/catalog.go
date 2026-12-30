package server

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

type entry struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	URL   string `json:"url"`
}

// Catalog mounts only the projects named by the operator. The first project
// keeps its original URLs so existing clients can still use /api/project.
func Catalog(roots []string, viewer http.Handler, machine string, viewers ...string) (http.Handler, error) {
	return catalog(roots, viewer, machine, "", viewers...)
}

func catalog(roots []string, viewer http.Handler, machine string, token string, viewers ...string) (http.Handler, error) {
	mux := http.NewServeMux()
	registry := newRegistry(token)
	registry.mount(mux)
	var entries []entry
	seen := map[string]bool{}
	mux.Handle("GET /projects/", http.NotFoundHandler())
	for i, root := range roots {
		p, err := project.Load(root)
		if err != nil {
			return nil, err
		}
		if !project.ValidID(p.Id) || seen[p.Id] {
			return nil, fmt.Errorf("invalid or duplicate project ID %q", p.Id)
		}
		seen[p.Id] = true
		handler, err := registry.handlerForMachine(root, viewer, machine, viewers...)
		if err != nil {
			return nil, err
		}
		prefix := "/projects/" + p.Id
		registry.mountReads(mux, prefix)
		mux.Handle("GET "+prefix+"/", http.StripPrefix(prefix, handler))
		if i == 0 {
			mux.Handle("GET /", handler)
		}
		entries = append(entries, entry{p.Id, p.Title, prefix + "/"})
	}
	mux.HandleFunc("GET /api/projects", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		json.NewEncoder(w).Encode(entries)
	})
	return mux, nil
}
