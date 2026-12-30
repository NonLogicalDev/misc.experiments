package artifactproxy

import (
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"

	"google.golang.org/protobuf/reflect/protoreflect"
)

// Reuse the HTTP proxy's scratch space across short range requests. Each
// active transfer owns its buffer until ReverseProxy has finished copying.
const proxyBufferSize = 32 << 10

type proxyBuffers struct{ pool sync.Pool }

func (b *proxyBuffers) Get() []byte {
	if v := b.pool.Get(); v != nil {
		return v.(*[proxyBufferSize]byte)[:]
	}
	return make([]byte, proxyBufferSize)
}

func (b *proxyBuffers) Put(p []byte) {
	if cap(p) == proxyBufferSize {
		b.pool.Put((*[proxyBufferSize]byte)(p[:proxyBufferSize]))
	}
}

// ProxyBuffers supplies scratch buffers for both HTTP proxies.
var ProxyBuffers proxyBuffers

// New forwards a validated resource path without forwarding client credentials.
// The caller supplies the trusted HTTP transport for TCP or a Unix domain socket.
func New(transport http.RoundTripper, host string) http.Handler {
	target := &url.URL{Scheme: "http", Host: host}
	return &httputil.ReverseProxy{
		Transport:  transport,
		BufferPool: &ProxyBuffers,
		Rewrite: func(req *httputil.ProxyRequest) {
			req.Out.URL.Path = "/" + req.In.PathValue("resource")
			req.Out.URL.RawPath = ""
			req.SetURL(target)
			// Forward range and validation requests, never browser credentials.
			req.Out.Header = make(http.Header)
			for _, name := range []string{"Accept", "Range", "If-Range", "If-Match", "If-None-Match", "If-Modified-Since", "If-Unmodified-Since"} {
				for _, v := range req.In.Header.Values(name) {
					req.Out.Header.Add(name, v)
				}
			}
			if req.In.Method == http.MethodPost {
				for _, name := range []string{"Content-Type", "Content-Encoding", "Connect-Protocol-Version", "Connect-Timeout-Ms"} {
					if value := req.In.Header.Get(name); value != "" {
						req.Out.Header.Set(name, value)
					}
				}
			}
			req.Out.Header.Set("Accept-Encoding", "identity")
			req.Out.Header.Set("X-SphereDim-Resource-Provider", "1")
		},
		ModifyResponse: func(res *http.Response) error {
			if res.StatusCode >= 300 && res.StatusCode < 400 && res.StatusCode != http.StatusNotModified {
				return fmt.Errorf("resource provider returned a redirect")
			}
			res.Header.Del("Set-Cookie")
			res.Header.Del("Location")
			// A relative discovery link would point at the graph asset alias.
			if res.Request != nil && res.Request.PathValue("id") != "" {
				res.Header.Del("Link")
			}
			res.Header.Set("X-Content-Type-Options", "nosniff")
			res.Header.Set("Content-Security-Policy", "sandbox; default-src 'none'")
			return nil
		},
	}
}

// MountRPC admits Connect calls below any configured mount. Only the machine
// proxy knows which service names each implementation actually serves.
func MountRPC(mux *http.ServeMux, prefix string, next http.Handler) {
	mux.HandleFunc("POST "+prefix+"/api/resources/{provider}/{resource...}", func(w http.ResponseWriter, r *http.Request) {
		parts := strings.Split(r.PathValue("resource"), "/")
		n := len(parts)
		if n < 3 || parts[n-3] != "rpc" || !protoreflect.FullName(parts[n-2]).IsValid() || !protoreflect.Name(parts[n-1]).IsValid() {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "Expected an RPC service and method", http.StatusMethodNotAllowed)
			return
		}
		next.ServeHTTP(w, r)
	})
}
