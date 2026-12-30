package main

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/artifactproxy"
)

// Keep the local viewer and its selected plugins at every project URL. Forward
// only read requests for project data and legacy scene features.
func remoteViewer(address string, viewer http.Handler, bindings ...string) (http.Handler, error) {
	target, err := url.Parse(address)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") ||
		target.Hostname() == "" || target.User != nil || target.RawQuery != "" || target.Fragment != "" {
		return nil, fmt.Errorf("--server expects an HTTP or HTTPS server URL")
	}
	target.Path = strings.TrimRight(target.Path, "/")
	missing := errors.New("no feature file on project server")
	proxy := &httputil.ReverseProxy{
		BufferPool: &artifactproxy.ProxyBuffers,
		Rewrite: func(req *httputil.ProxyRequest) {
			req.SetURL(target)
			req.Out.Header.Set("X-SphereDim-Viewer", "1")
			// Local browser credentials don't belong to the project server.
			req.Out.Header.Del("Authorization")
			req.Out.Header.Del("Cookie")
			req.Out.Header.Del("Referer")
		},
		ModifyResponse: func(res *http.Response) error {
			if res.StatusCode == http.StatusNotFound && res.Request.PathValue("feature") != "" {
				return missing
			}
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
	api := http.NewServeMux()
	api.Handle("GET /", forward)
	// Forward read services only. Artifact servers register directly with the project API.
	for _, prefix := range []string{"", "/projects/{id}"} {
		api.Handle("POST "+prefix+"/api/rpc/spheredim.rpc.v1.ProjectService/{method}", forward)
		artifactproxy.MountRPC(api, prefix, forward)
	}
	api.Handle("POST /api/rpc/spheredim.rpc.v1.ArtifactRegistry/List", forward)
	pages, err := viewerHandler(api, viewer, bindings...)
	if err != nil {
		return nil, err
	}
	// Older servers served feature masks alongside the UI. A standalone
	// project API leaves these files to the viewer's local web directory.
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		if err == missing {
			pages.ServeHTTP(w, r)
			return
		}
		http.Error(w, "Project server unavailable", http.StatusBadGateway)
	}
	mux := http.NewServeMux()
	mux.Handle("GET /features/{feature...}", forward)
	mux.Handle("GET /projects/{id}/features/{feature...}", forward)
	mux.Handle("/", pages)
	return mux, nil
}
