package server

import (
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// A registration only supplies a port. Keep the service on loopback even
// when SphereDim publishes the project's read-only endpoints on the LAN.
func resourceProxy(id string, port uint16) http.Handler {
	target := &url.URL{Scheme: "http", Host: "127.0.0.1:" + strconv.Itoa(int(port))}
	proxy := &httputil.ReverseProxy{
		Transport: resourceTransport,
		Rewrite: func(req *httputil.ProxyRequest) {
			req.Out.URL.Path = "/" + id + "/" + req.In.PathValue("resource")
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
