package main

import (
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
)

// Keep the local viewer and its selected plugins at every project URL. Only
// project data and named viewers come from the operator's configured server.
func remoteViewer(address string, viewer http.Handler) (http.Handler, error) {
	target, err := url.Parse(address)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") ||
		target.Hostname() == "" || target.User != nil || target.RawQuery != "" || target.Fragment != "" {
		return nil, fmt.Errorf("--server expects an HTTP or HTTPS server URL")
	}
	target.Path = strings.TrimRight(target.Path, "/")
	proxy := &httputil.ReverseProxy{
		BufferPool: &server.ProxyBuffers,
		Rewrite: func(req *httputil.ProxyRequest) {
			req.SetURL(target)
			req.Out.Header.Set("X-SphereDim-Viewer", "1")
			// Local browser credentials don't belong to the project server.
			req.Out.Header.Del("Authorization")
			req.Out.Header.Del("Cookie")
			req.Out.Header.Del("Referer")
		},
		ModifyResponse: func(res *http.Response) error {
			res.Header.Del("Set-Cookie")
			return nil
		},
	}
	forward := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-SphereDim-Viewer") != "" {
			http.Error(w, "Connect the viewer directly to the SphereDim server", http.StatusLoopDetected)
			return
		}
		proxy.ServeHTTP(w, r)
	})
	mux := http.NewServeMux()
	for _, path := range []string{"api/", "viewers/", "features/"} {
		mux.Handle("GET /"+path, forward)
		mux.Handle("GET /projects/{id}/"+path, forward)
	}
	mux.Handle("GET /", viewer)
	mux.Handle("GET /projects/", http.NotFoundHandler())
	mux.HandleFunc("GET /projects/{id}/", func(w http.ResponseWriter, r *http.Request) {
		http.StripPrefix("/projects/"+r.PathValue("id"), viewer).ServeHTTP(w, r)
	})
	return mux, nil
}
