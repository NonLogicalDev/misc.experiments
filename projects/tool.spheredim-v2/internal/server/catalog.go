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

// Mount only the projects named by the operator. The first project
// keeps its original API paths for single-project clients.
func catalog(roots []string, machine, token string) (http.Handler, error) {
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
		handler, err := registry.handlerForMachine(root, machine)
		if err != nil {
			return nil, err
		}
		prefix := "/projects/" + p.Id
		registry.mountReads(mux, prefix)
		mux.Handle("GET "+prefix+"/api/", http.StripPrefix(prefix, handler))
		if i == 0 {
			mux.Handle("GET /api/", handler)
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
