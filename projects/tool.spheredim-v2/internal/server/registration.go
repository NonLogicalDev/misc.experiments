package server

import (
	"context"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"net/netip"
	"regexp"
	"sort"
	"sync"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	services "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1/proto_rpc_v1connect"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/artifactproxy"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

const leaseTTL = 30 * time.Second

var instanceID = regexp.MustCompile("^[a-f0-9]{32}$")

// One registry serves all projects on the same API.
type artifactRegistry struct {
	mu      sync.Mutex
	servers map[string]lease
}

type lease struct {
	endpoint netip.AddrPort
	instance string
	expires  time.Time
	handler  http.Handler
}

func newRegistry() *artifactRegistry {
	return &artifactRegistry{servers: make(map[string]lease)}
}

func (a *artifactRegistry) mount(mux *http.ServeMux) {
	a.mountReads(mux, "")
	path, h := services.NewArtifactRegistryHandler(a, connect.WithReadMaxBytes(1024), connect.WithRequireConnectProtocolHeader())
	mux.Handle("POST /api/rpc"+path, http.StripPrefix("/api/rpc", h))
}

// Existing project URLs remain read aliases. All clients see the same
// namespace, independent of which project was opened or mounted first.
func (a *artifactRegistry) mountReads(mux *http.ServeMux, prefix string) {
	mux.HandleFunc("GET "+prefix+"/api/artifact-servers", a.list)
	mux.HandleFunc("GET "+prefix+"/api/resources/{provider}/{resource...}", a.serve)
	artifactproxy.MountRPC(mux, prefix, http.HandlerFunc(a.serve))
}

// Expiry is checked under the lock on reads and writes. No background
// goroutine or database update is required when the server becomes idle.
func (a *artifactRegistry) current(name string) lease {
	entry := a.servers[name]
	if !entry.expires.After(time.Now()) {
		delete(a.servers, name)
		return lease{}
	}
	return entry
}

func (a *artifactRegistry) names() []string {
	a.mu.Lock()
	names := make([]string, 0, len(a.servers))
	for name := range a.servers {
		if a.current(name).handler != nil {
			names = append(names, name)
		}
	}
	a.mu.Unlock()
	sort.Strings(names)
	return names
}

func (a *artifactRegistry) list(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(a.names())
}

func (a *artifactRegistry) List(context.Context, *connect.Request[pb.ListIn]) (*connect.Response[pb.ListOut], error) {
	return connect.NewResponse(&pb.ListOut{Names: a.names()}), nil
}

func (a *artifactRegistry) Register(_ context.Context, r *connect.Request[pb.RegisterIn]) (*connect.Response[pb.RegisterOut], error) {
	if err := a.update(r.Peer(), r.Header(), r.Msg, false, r.Msg.Force); err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.RegisterOut{TtlMillis: uint32(leaseTTL.Milliseconds())}), nil
}

func (a *artifactRegistry) Unregister(_ context.Context, r *connect.Request[pb.UnregisterIn]) (*connect.Response[pb.UnregisterOut], error) {
	if err := a.update(r.Peer(), r.Header(), r.Msg, true, false); err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UnregisterOut{}), nil
}

type identity interface {
	GetName() string
	GetPort() uint32
	GetInstance() string
	proto.Message
}

func (a *artifactRegistry) update(remote connect.Peer, header http.Header, req identity, remove, force bool) error {
	peer, err := netip.ParseAddrPort(remote.Addr)
	if err != nil {
		return connect.NewError(connect.CodeInvalidArgument, errors.New("invalid peer address"))
	}
	if header.Get("Origin") != "" {
		return connect.NewError(connect.CodePermissionDenied, errors.New("register directly with the project API"))
	}

	kind, _, _ := mime.ParseMediaType(header.Get("Content-Type"))
	if kind != "application/proto" || len(req.ProtoReflect().GetUnknown()) != 0 || !project.ValidID(req.GetName()) || req.GetPort() == 0 || req.GetPort() > 65535 || !instanceID.MatchString(req.GetInstance()) {
		return connect.NewError(connect.CodeInvalidArgument, errors.New("invalid artifact server registration"))
	}
	// Use the connection's source IP, never a host supplied in headers or project data.
	endpoint := netip.AddrPortFrom(peer.Addr().Unmap(), uint16(req.GetPort()))
	a.mu.Lock()
	defer a.mu.Unlock()
	entry := a.current(req.GetName())
	if entry.handler != nil && (entry.endpoint != endpoint || entry.instance != req.GetInstance()) && !force {
		return connect.NewError(connect.CodeAlreadyExists, errors.New("artifact server name already registered"))
	}
	if remove {
		delete(a.servers, req.GetName())
		return nil
	}
	if entry.handler == nil || force {
		entry = lease{endpoint: endpoint, instance: req.GetInstance(), handler: resourceProxy(endpoint)}
	}
	entry.expires = time.Now().Add(leaseTTL)
	a.servers[req.GetName()] = entry
	return nil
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
