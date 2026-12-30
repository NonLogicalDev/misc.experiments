package server

import (
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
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

// A registration only supplies a port. Keep the service on loopback even
// when SphereDim publishes the project's read-only endpoints on the LAN.
func resourceProxy(port uint16) http.Handler {
	target := &url.URL{Scheme: "http", Host: "127.0.0.1:" + strconv.Itoa(int(port))}
	proxy := &httputil.ReverseProxy{
		Transport:  resourceTransport,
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
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.PathValue("resource")
		if r.ContentLength != 0 || path == "." || !fs.ValidPath(path) ||
			strings.ContainsAny(path, "\\%\x00") || strings.Contains(strings.ToLower(r.URL.RawPath), "%2f") {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("X-SphereDim-Resource-Provider") != "" {
			http.Error(w, "Resource provider loop", http.StatusLoopDetected)
			return
		}
		proxy.ServeHTTP(w, r)
	})
}

var resourceTransport = &http.Transport{ResponseHeaderTimeout: 30 * time.Second, IdleConnTimeout: 30 * time.Second}
