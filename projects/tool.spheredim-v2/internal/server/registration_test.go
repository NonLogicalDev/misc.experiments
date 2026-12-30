package server

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func registrationFixture(t *testing.T) (http.Handler, string) {
	t.Helper()
	dir := t.TempDir()
	for _, id := range []string{"walk", "photos"} {
		if err := project.Init("../../examples/"+id, filepath.Join(dir, id)); err != nil {
			t.Fatal(err)
		}
	}
	token := rand.Text() + rand.Text()
	file := filepath.Join(dir, "token")
	if err := os.WriteFile(file, []byte(token+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	opts := Options{Project: filepath.Join(dir, "walk"), Flags: Flags{
		Also: []string{filepath.Join(dir, "photos")}, ArtifactTokenFile: file,
	}}
	h, err := opts.handler(fstest.MapFS{"index.html": {Data: []byte("viewer")}})
	if err != nil {
		t.Fatal(err)
	}
	return h, token
}

func TestArtifactServerLifecycle(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.RequestURI != "/walk/scene/17.bin?lod=2" || r.Header.Get("Authorization") != "" {
			t.Errorf("unexpected upstream request %s or forwarded credentials", r.RequestURI)
		}
		http.ServeContent(w, r, "17.bin", time.Time{}, strings.NewReader("abcdef"))
	}))
	defer upstream.Close()
	port := upstream.Listener.Addr().(*net.TCPAddr).Port
	body := fmt.Sprintf(`{"port":%d,"instance":"0123456789abcdef0123456789abcdef"}`, port)
	other := strings.Replace(body, "abcdef", "123456", 1)
	otherPort := fmt.Sprintf(`{"port":%d,"instance":"0123456789abcdef0123456789abcdef"}`, port%65535+1)
	h, token := registrationFixture(t)
	server := httptest.NewServer(h)
	defer server.Close()

	send := func(method, path, payload string, status int) []byte {
		t.Helper()
		req, err := http.NewRequest(method, server.URL+path, strings.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		if payload != "" {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if strings.Contains(path, "/resources/") {
			req.Header.Set("Range", "bytes=1-3")
		}
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		data, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != status {
			t.Fatalf("%s %s: got %d %q (%v), want %d", method, path, res.StatusCode, data, err, status)
		}
		return data
	}
	list := func(path string, want ...string) {
		t.Helper()
		data := send("GET", path, "", 200)
		var got []string
		if json.Unmarshal(data, &got) != nil || got == nil || !slices.Equal(got, want) {
			t.Fatalf("GET %s: got %s, want names %v", path, data, want)
		}
	}
	const walk = "/projects/walk/api/artifact-servers"
	const photos = "/projects/photos/api/artifact-servers"
	const resource = "/api/resources/tiles/scene/17.bin?lod=2"
	list(walk)
	send("GET", "/projects/walk"+resource, "", 404)
	for range 2 {
		data := send("PUT", walk+"/tiles", body, 200)
		var reply struct {
			TTL int `json:"ttlSeconds"`
		}
		if json.Unmarshal(data, &reply) != nil || reply.TTL != 30 {
			t.Fatalf("expected 30 second lease, got %s", data)
		}
	}
	for _, mismatch := range []string{other, otherPort} {
		send("PUT", walk+"/tiles", mismatch, 409)
		send("DELETE", walk+"/tiles", mismatch, 409)
	}
	send("PUT", walk+"/layers", body, 200)
	list(walk, "layers", "tiles")
	list("/api/artifact-servers", "layers", "tiles")
	list(photos)
	send("GET", "/projects/photos"+resource, "", 404)
	if data := send("GET", "/projects/walk"+resource, "", 206); string(data) != "bcd" {
		t.Fatalf("range read returned %q", data)
	}
	send("PUT", photos+"/tiles", other, 200)
	send("DELETE", walk+"/tiles", body, 204)
	list(walk, "layers")
	list(photos, "tiles")
	send("GET", "/projects/walk"+resource, "", 404)
	send("PUT", walk+"/tiles", other, 200)
	list(walk, "layers", "tiles")
}

func TestArtifactServerRegistrationChecks(t *testing.T) {
	h, token := registrationFixture(t)
	const path = "http://127.0.0.1/projects/walk/api/artifact-servers/tiles"
	const valid = `{"port":8200,"instance":"0123456789abcdef0123456789abcdef"}`
	for _, tc := range []struct {
		name, auth, body string
		status           int
	}{
		{"missing token", "", valid, 403},
		{"incorrect token", "Bearer " + rand.Text(), valid, 403},
		{"remote client", "Bearer " + token, valid, 403},
		{"browser origin", "Bearer " + token, valid, 403},
		{"invalid JSON", "Bearer " + token, "{", 400},
		{"trailing JSON", "Bearer " + token, valid + "{}", 400},
		{"URL override", "Bearer " + token, strings.Replace(valid, "{", `{"url":"https://example.invalid/",`, 1), 400},
		{"zero port", "Bearer " + token, strings.Replace(valid, "8200", "0", 1), 400},
		{"port too large", "Bearer " + token, strings.Replace(valid, "8200", "65536", 1), 400},
		{"short instance", "Bearer " + token, `{"port":8200,"instance":"abc"}`, 400},
		{"invalid hex", "Bearer " + token, strings.Replace(valid, "abcd", "ABCD", 1), 400},
	} {
		for _, method := range []string{"PUT", "DELETE"} {
			req := httptest.NewRequest(method, path, strings.NewReader(tc.body))
			req.RemoteAddr = "127.0.0.1:12345"
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", tc.auth)
			switch tc.name {
			case "remote client":
				req.RemoteAddr = "192.0.2.1:12345"
				req.Header.Set("X-Forwarded-For", "127.0.0.1")
			case "browser origin":
				req.Header.Set("Origin", "http://127.0.0.1")
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tc.status {
				t.Errorf("%s %s: got %d, want %d", method, tc.name, rec.Code, tc.status)
			}
		}
	}
}

func TestConcurrentArtifactServerClaims(t *testing.T) {
	h, token := registrationFixture(t)
	const attempts = 8
	start := make(chan struct{})
	results := make(chan int, attempts)
	for i := range attempts {
		go func() {
			payload := fmt.Sprintf(`{"port":8200,"instance":"%032x"}`, i+1)
			req := httptest.NewRequest("PUT", "http://127.0.0.1/projects/walk/api/artifact-servers/tiles", strings.NewReader(payload))
			req.RemoteAddr = "127.0.0.1:12345"
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			<-start
			h.ServeHTTP(rec, req)
			results <- rec.Code
		}()
	}
	close(start)
	count := map[int]int{}
	for range attempts {
		count[<-results]++
	}
	if count[200] != 1 || count[409] != attempts-1 {
		t.Fatalf("expected one owner and %d conflicts, got %v", attempts-1, count)
	}
}
