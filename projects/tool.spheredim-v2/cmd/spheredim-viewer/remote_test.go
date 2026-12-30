package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRemoteViewer(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("forwarded browser credentials")
		}
		w.Header().Set("Set-Cookie", "session=remote")
		if r.Header.Get("Range") == "bytes=1-3" {
			w.Header().Set("Content-Range", "bytes 1-3/5")
			w.WriteHeader(http.StatusPartialContent)
			fmt.Fprint(w, "123")
			return
		}
		fmt.Fprint(w, r.URL.RequestURI())
	}))
	defer upstream.Close()
	viewer := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "local "+r.URL.Path)
	})
	bundle := viewerZip(t, map[string]string{"index.html": "local metrics"})
	h, err := remoteViewer(upstream.URL+"/sphere/", viewer, "metrics="+bundle)
	if err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]string{
		"/":                                     "local /",
		"/projects/first/":                      "local /",
		"/projects/second/assets/app.js":        "local /assets/app.js",
		"/api/artifact-servers":                 "/sphere/api/artifact-servers",
		"/api/resources/survey/track.json":      "/sphere/api/resources/survey/track.json",
		"/api/projects":                         "/sphere/api/projects",
		"/api/project":                          "/sphere/api/project",
		"/projects/first/api/attempts":          "/sphere/projects/first/api/attempts",
		"/projects/second/api/logs/run?tail=50": "/sphere/projects/second/api/logs/run?tail=50",
		"/viewers/metrics/":                     "local metrics",
		"/projects/second/viewers/metrics/":     "local metrics",
		"/projects/first/features/model.json":   "/sphere/projects/first/features/model.json",
	} {
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Cookie", "local=1")
		req.Header.Set("Authorization", "local")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != 200 || rec.Body.String() != want || rec.Header().Get("Set-Cookie") != "" {
			t.Errorf("%s got %d %q, want %q", path, rec.Code, rec.Body.String(), want)
		}
	}
	req := httptest.NewRequest("GET", "/projects/second/api/assets/points", nil)
	req.Header.Set("Range", "bytes=1-3")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 206 || rec.Body.String() != "123" || rec.Header().Get("Content-Range") != "bytes 1-3/5" {
		t.Fatal("lost range response")
	}
	rec = httptest.NewRecorder()
	req = httptest.NewRequest("GET", "/api/projects", nil)
	req.Header.Set("X-SphereDim-Viewer", "1")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusLoopDetected {
		t.Fatal("forwarded a request back to the viewer")
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("POST", "/api/project", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatal("accepted a write")
	}
}

func TestServerAddress(t *testing.T) {
	for _, address := range []string{"file:///tmp/data", "/projects", "http://", "https://user:password@host", "http://host?x=1"} {
		if _, err := remoteViewer(address, http.NotFoundHandler()); err == nil {
			t.Errorf("accepted %q", address)
		}
	}
}

func TestLocalFeatureMasksWithStandaloneAPI(t *testing.T) {
	upstream := httptest.NewServer(http.NotFoundHandler())
	defer upstream.Close()
	web := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, r.URL.Path)
	})
	h, err := remoteViewer(upstream.URL, web)
	if err != nil {
		t.Fatal(err)
	}
	for _, prefix := range []string{"", "/projects/walk"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", prefix+"/features/one.bin", nil))
		if rec.Code != 200 || rec.Body.String() != "/features/one.bin" {
			t.Errorf("mask: %d %q", rec.Code, rec.Body.String())
		}
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", prefix+"/api/assets/unknown", nil))
		if rec.Code != 404 {
			t.Errorf("missing asset returned %d", rec.Code)
		}
	}
}
