package worker

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func runResource(t *testing.T, r Resource, want string, args ...string) string {
	t.Helper()
	dir := t.TempDir()
	job := Job{
		Argv: tool(args...), Outputs: []string{"result"}, Stdout: "result",
		Resources: map[string]Resource{"a/b": r},
	}
	original := slices.Clone(job.Argv)
	if code, err := Run(context.Background(), job, dir); code != 0 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
	if !slices.Equal(original, job.Argv) {
		t.Fatalf("changed caller arguments: %v", job.Argv)
	}
	checkContents(t, filepath.Join(dir, "outputs/result"), want)
	if r.Direct {
		if files, err := os.ReadDir(filepath.Join(dir, "inputs")); err != nil || len(files) != 0 {
			t.Fatalf("unexpected staged inputs: %v, %v", files, err)
		}
	}
	return dir
}

func TestLocalResourcePreference(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("unexpected request for a local input")
	}))
	defer server.Close()
	dir := t.TempDir()
	path := filepath.Join(dir, "local file")
	if err := os.WriteFile(path, []byte("source"), 0600); err != nil {
		t.Fatal(err)
	}
	r := Resource{Path: path, URL: server.URL}
	runResource(t, r, "source", "stage")
	checkContents(t, path, "source")
	runResource(t, r, filepath.Join("inputs", "a/b"), "literal", "{resource:a/b}")
	r.Direct = true
	runResource(t, r, path, "literal", "{resource:a/b}")
	r.Path = dir
	runResource(t, r, dir, "literal", "{resource:a/b}")
}

func TestRemoteResource(t *testing.T) {
	var downloads, reads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.RequestURI {
		case "/scan?size=full":
			downloads.Add(1)
		case "/scan/prim.usda?path=%2FRoot&attribute=points":
			reads.Add(1)
			if r.Header.Get("Range") != "bytes=2-4" {
				t.Errorf("unexpected range: %s", r.Header.Get("Range"))
			}
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.RequestURI)
		}
		http.ServeContent(w, r, "test.bin", time.Time{}, strings.NewReader("abcdef"))
	}))
	defer server.Close()
	missing := filepath.Join(t.TempDir(), "missing")
	runResource(t, Resource{Path: missing, URL: server.URL + "/scan?size=full"}, "abcdef", "stage")
	runResource(t, Resource{Path: missing, URL: server.URL + "/scan", Direct: true}, "cde", "range", "{resource:a/b}")
	if downloads.Load() != 1 || reads.Load() != 1 {
		t.Fatalf("got %d downloads and %d range requests", downloads.Load(), reads.Load())
	}
}

func TestResourceFailures(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/redirect":
			http.Redirect(w, r, "/unexpected", http.StatusFound)
		case "/short":
			w.Header().Set("Content-Length", "10")
			w.Write([]byte("short"))
		case "/partial":
			w.WriteHeader(http.StatusPartialContent)
		case "/missing":
			http.NotFound(w, r)
		default:
			t.Error("worker followed redirect")
		}
	}))
	defer server.Close()
	for _, r := range []Resource{
		{Path: t.TempDir()},
		{Path: filepath.Join(t.TempDir(), "missing"), Direct: true},
		{URL: server.URL + "/redirect"}, {URL: server.URL + "/short"},
		{URL: server.URL + "/partial"}, {URL: server.URL + "/missing"},
	} {
		dir := t.TempDir()
		job := Job{Argv: tool("noop", "{resource:a}"), Resources: map[string]Resource{"a": r}}
		if code, err := Run(context.Background(), job, dir); code != -1 || err == nil {
			t.Errorf("expected setup failure for %+v, got exit %d: %v", r, code, err)
		}
		if _, err := os.Lstat(filepath.Join(dir, "inputs/a")); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("partial file left for %+v: %v", r, err)
		}
	}
}

func TestResourceValidation(t *testing.T) {
	cmd := tool("noop", "{resource:scan}")
	for _, r := range []Resource{
		{}, {URL: "file:///etc/hosts"}, {URL: "http:///missing-host"},
		{URL: "https://user:secret@example.org"}, {URL: "https://example.org/#fragment"},
	} {
		if err := (Job{Argv: cmd, Resources: map[string]Resource{"scan": r}}).Validate(); err == nil {
			t.Errorf("accepted invalid resource %+v", r)
		}
	}
	direct := map[string]Resource{"scan": {Path: "source", Direct: true}}
	for _, j := range []Job{
		{Argv: cmd, Resources: direct, Inputs: map[string]string{"SCAN": "other"}},
		{Argv: cmd, Resources: direct, Inputs: map[string]string{"scan/file": "other"}},
		{Argv: cmd, Resources: map[string]Resource{"../scan": {Path: "other"}}},
		{Argv: cmd},
		{Argv: tool("noop"), Resources: direct},
		{Argv: []string{"{resource:scan}"}, Resources: direct},
		{Argv: tool("noop", "--input={resource:scan}"), Resources: direct},
		{Argv: tool("noop", "{resource:scan"), Resources: direct},
	} {
		if err := j.Validate(); err == nil {
			t.Errorf("accepted invalid job %+v", j)
		}
	}
}

func TestLegacyInputPlaceholder(t *testing.T) {
	dir := t.TempDir()
	input := filepath.Join(dir, "source")
	if err := os.WriteFile(input, []byte("data"), 0600); err != nil {
		t.Fatal(err)
	}
	job := Job{
		Argv: tool("literal", "{resource:scan}"), Inputs: map[string]string{"scan": input},
		Outputs: []string{"out"}, Stdout: "out",
	}
	if code, err := Run(context.Background(), job, dir); code != 0 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
	checkContents(t, filepath.Join(dir, "outputs/out"), filepath.Join("inputs", "scan"))
	checkContents(t, filepath.Join(dir, "inputs/scan"), "data")
}

func TestCancelResourceDownload(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cancel()
		<-r.Context().Done()
	}))
	defer server.Close()
	job := Job{Argv: tool("noop"), Resources: map[string]Resource{"scan": {URL: server.URL}}}
	if code, err := Run(ctx, job, t.TempDir()); code != -1 || !errors.Is(err, context.Canceled) {
		t.Fatalf("expected canceled download, got exit %d: %v", code, err)
	}
}
