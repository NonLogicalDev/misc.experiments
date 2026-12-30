package server

import (
	"io/fs"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/artifactproxy"
)

func resourceProxy(endpoint netip.AddrPort) http.Handler {
	proxy := artifactproxy.New(resourceTransport, endpoint.String())
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.PathValue("resource")
		if (r.Method != "POST" && r.ContentLength != 0) || path == "." || !fs.ValidPath(path) ||
			strings.ContainsAny(path, "\\%\x00") || strings.Contains(strings.ToLower(r.URL.RawPath), "%2f") {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("X-SphereDim-Resource-Provider") != "" {
			http.Error(w, "Resource provider loop", http.StatusLoopDetected)
			return
		}
		if r.Method == "POST" {
			if r.ContentLength > 1<<20 {
				http.Error(w, "Invalid RPC", 400)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		}
		proxy.ServeHTTP(w, r)
	})
}

var resourceTransport = &http.Transport{ResponseHeaderTimeout: 30 * time.Second, IdleConnTimeout: 30 * time.Second}
