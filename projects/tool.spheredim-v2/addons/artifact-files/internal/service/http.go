package service

import (
	"errors"
	"math"
	"net/http"
	"os"
	"path"
	"strings"

	"connectrpc.com/connect"

	services "artifact-files/gen/spheredim/files/v1/proto_files_v1connect"
	"artifact-files/internal/store"
)

type Service struct {
	catalog *store.Manifest
	members store.Members
}

type Limits struct {
	CacheBytes, MaxMemberBytes uint64
}

func DefaultLimits() Limits {
	return Limits{CacheBytes: 128 << 20, MaxMemberBytes: 96 << 20}
}

func Open(path string) (*Service, error) {
	return OpenWithLimits(path, DefaultLimits())
}

func OpenWithLimits(path string, limits Limits) (*Service, error) {
	if limits.MaxMemberBytes > math.MaxInt {
		return nil, errors.New("maximum member size exceeds the addressable buffer size")
	}
	catalog, err := store.Open(path)
	if err != nil {
		return nil, err
	}
	return &Service{catalog: catalog, members: store.Members{
		Cache: store.NewMemberCache(limits.CacheBytes), MaxBytes: limits.MaxMemberBytes,
	}}, nil
}

func serveFile(w http.ResponseWriter, r *http.Request, file *os.File, name, mime, kind string) {
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	if kind != "" {
		w.Header().Set("X-SphereDim-Artifact-Type", kind)
	}
	w.Header().Set("Content-Type", mime)
	// Preserve *os.File and the HTTP writer so Go can use sendfile for ranges.
	http.ServeContent(w, r, name, info.ModTime(), file)
}

func (m *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Add("Vary", "Accept")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Read only", 405)
		return
	}
	key := strings.TrimPrefix(r.URL.Path, "/")
	if !store.ValidPath(key) || strings.Contains(strings.ToLower(r.URL.RawPath), "%2f") {
		http.NotFound(w, r)
		return
	}
	items, err := m.catalog.Snapshot()
	if err != nil {
		http.Error(w, "Manifest unavailable", 503)
		return
	}
	if r.Method == http.MethodHead && key == "_spheredim/ready" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	for root := key; root != "."; root = path.Dir(root) {
		item, ok := items[root]
		if !ok {
			continue
		}
		op := strings.TrimPrefix(strings.TrimPrefix(key, root), "/")
		if item.Directory != "" {
			serveDirectory(w, r, item.Directory, op, item.ArtifactType)
			return
		}
		f, err := os.Open(item.File)
		if err != nil {
			http.Error(w, "Resource unavailable", 503)
			return
		}
		defer f.Close()
		if op == "" && item.Entry == nil {
			serveFile(w, r, f, root, item.ContentType, item.ArtifactType)
			return
		}
		m.serveOperation(w, r, f, root, store.EntryName(item), item.ContentType, item.ArtifactType, op)
		return
	}
	http.NotFound(w, r)
}

func (m *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	path, handler := services.NewFileServiceHandler(m, connect.WithReadMaxBytes(65536), connect.WithRequireConnectProtocolHeader())
	mux.Handle("POST "+path, handler)
	mux.Handle("/", m)
	return mux
}
