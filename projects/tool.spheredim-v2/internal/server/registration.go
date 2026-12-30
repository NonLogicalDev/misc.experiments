package server

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/netip"
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

const leaseTTL = 30 * time.Second

var instanceID = regexp.MustCompile("^[a-f0-9]{32}$")

// One registration covers all paths served by a process. Only the local operator
// enables registration. Neither project data nor clients choose a target URL.
type artifactRegistry struct {
	token   string
	now     func() time.Time
	mu      sync.Mutex
	servers map[string]lease
}

type registration struct {
	Port     uint16 `json:"port"`
	Instance string `json:"instance"`
}

type lease struct {
	registration
	expires time.Time
	handler http.Handler
}

func artifactToken(path string) (string, error) {
	if path == "" {
		return "", nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	token := strings.TrimSpace(string(data))
	if len(token) < 32 || len(token) > 512 || strings.IndexFunc(token, func(r rune) bool { return r < 33 || r > 126 }) >= 0 {
		return "", errors.New("artifact token must contain 32 to 512 printable ASCII characters without spaces")
	}
	return token, nil
}

func newRegistry(token string) *artifactRegistry {
	return &artifactRegistry{token: token, now: time.Now, servers: make(map[string]lease)}
}

func (a *artifactRegistry) mount(mux *http.ServeMux) {
	if a.token == "" {
		return
	}
	a.mountReads(mux, "")
	mux.HandleFunc("PUT /api/artifact-servers/{name}", a.register)
	mux.HandleFunc("DELETE /api/artifact-servers/{name}", a.register)
}

// Existing project URLs remain read aliases. All clients see the same
// namespace, independent of which project was opened or mounted first.
func (a *artifactRegistry) mountReads(mux *http.ServeMux, prefix string) {
	if a.token == "" {
		return
	}
	mux.HandleFunc("GET "+prefix+"/api/artifact-servers", a.list)
	mux.HandleFunc("GET "+prefix+"/api/resources/{provider}/{resource...}", a.serve)
}

// Expiry is checked under the lock on reads and writes. No background
// goroutine or database update is required when the server becomes idle.
func (a *artifactRegistry) current(name string) lease {
	entry := a.servers[name]
	if !entry.expires.After(a.now()) {
		delete(a.servers, name)
		return lease{}
	}
	return entry
}

func (a *artifactRegistry) list(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	names := make([]string, 0, len(a.servers))
	for name := range a.servers {
		if a.current(name).handler != nil {
			names = append(names, name)
		}
	}
	a.mu.Unlock()
	sort.Strings(names)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(names)
}

func (a *artifactRegistry) register(w http.ResponseWriter, r *http.Request) {
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil || !peer.Addr().IsLoopback() || r.Header.Get("Origin") != "" ||
		subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+a.token)) != 1 {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	name := r.PathValue("name")
	kind, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	var req registration
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	dec.DisallowUnknownFields()
	if !project.ValidID(name) || kind != "application/json" || dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || req.Port == 0 || !instanceID.MatchString(req.Instance) {
		http.Error(w, "Invalid artifact server registration", http.StatusBadRequest)
		return
	}
	a.mu.Lock()
	entry := a.current(name)
	if entry.handler != nil && entry.registration != req {
		a.mu.Unlock()
		http.Error(w, "Artifact server name already registered", http.StatusConflict)
		return
	}
	if r.Method == http.MethodDelete {
		delete(a.servers, name)
		a.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if entry.handler == nil {
		entry = lease{registration: req, handler: resourceProxy(req.Port)}
	}
	entry.expires = a.now().Add(leaseTTL)
	a.servers[name] = entry
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]int{"ttlSeconds": int(leaseTTL / time.Second)})
}

func (a *artifactRegistry) serve(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	handler := a.current(r.PathValue("provider")).handler
	a.mu.Unlock()
	if handler == nil {
		http.NotFound(w, r)
		return
	}
	handler.ServeHTTP(w, r)
}
