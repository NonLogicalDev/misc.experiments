package server_test

import (
	"bytes"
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
	"time"

	"google.golang.org/protobuf/proto"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	server "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
)

func registrationBody(t *testing.T, name string, port int, instance string) []byte {
	t.Helper()
	body, err := proto.Marshal(&pb.RegisterIn{Name: name, Port: uint32(port), Instance: instance})
	if err != nil {
		t.Fatal(err)
	}
	return body
}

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
	opts := server.Options{Project: filepath.Join(dir, "walk"), Flags: server.Flags{
		Also: []string{filepath.Join(dir, "photos")}, ArtifactTokenFile: file,
	}}
	h, err := opts.Handler()
	if err != nil {
		t.Fatal(err)
	}
	return h, token
}

func TestArtifactServerLifecycle(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("forwarded registration credentials")
		}
		if r.RequestURI == "/track.json" {
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"positions":[]}`)
			return
		}
		if r.RequestURI != "/scene/17.bin?lod=2" {
			t.Errorf("unexpected upstream request %s or forwarded credentials", r.RequestURI)
		}
		http.ServeContent(w, r, "17.bin", time.Time{}, strings.NewReader("abcdef"))
	}))
	defer upstream.Close()
	port := upstream.Listener.Addr().(*net.TCPAddr).Port
	const instance = "0123456789abcdef0123456789abcdef"
	body := registrationBody(t, "tiles", port, instance)
	other := registrationBody(t, "tiles", port, strings.Repeat("b", 32))
	otherPort := registrationBody(t, "tiles", port%65535+1, instance)
	h, token := registrationFixture(t)
	server := httptest.NewServer(h)
	defer server.Close()

	send := func(method, path string, payload []byte, status int, accept ...string) []byte {
		t.Helper()
		req, err := http.NewRequest(method, server.URL+path, bytes.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		if payload != nil {
			req.Header.Set("Content-Type", "application/proto")
			req.Header.Set("Connect-Protocol-Version", "1")
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if len(accept) > 0 {
			req.Header.Set("Accept", accept[0])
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
		if status == 200 && (method == "POST" || len(accept) > 0) && res.Header.Get("Content-Type") != "application/proto" {
			t.Fatalf("expected binary registration response, got %s", res.Header.Get("Content-Type"))
		}
		return data
	}
	list := func(path string, want ...string) {
		t.Helper()
		data := send("GET", path, nil, 200)
		var got []string
		if json.Unmarshal(data, &got) != nil || got == nil || !slices.Equal(got, want) {
			t.Fatalf("GET %s: got %s, want names %v", path, data, want)
		}
	}
	const registry = "/api/artifact-servers"
	const register = "/api/rpc/spheredim.rpc.v1.ArtifactRegistry/Register"
	const unregister = "/api/rpc/spheredim.rpc.v1.ArtifactRegistry/Unregister"
	const resource = "/api/resources/tiles/scene/17.bin?lod=2"
	list(registry)
	send("GET", "/projects/walk"+resource, nil, 404)
	for range 2 {
		data := send("POST", register, body, 200)
		var reply pb.RegisterOut
		if proto.Unmarshal(data, &reply) != nil || reply.TtlMillis != 30000 {
			t.Fatalf("expected 30 second lease, got %d ms", reply.TtlMillis)
		}
	}
	for _, mismatch := range [][]byte{other, otherPort} {
		send("POST", register, mismatch, 409)
		send("POST", unregister, mismatch, 409)
	}
	// A single registration routes unrelated media types without declaring
	// any artifacts or formats to SphereDim.
	res, err := server.Client().Get(server.URL + "/api/resources/tiles/track.json")
	if err != nil {
		t.Fatal(err)
	}
	content, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/json" || string(content) != `{"positions":[]}` {
		t.Fatalf("unexpected metadata %d %s %v", res.StatusCode, content, err)
	}
	list(registry, "tiles")
	send("POST", register, registrationBody(t, "layers", port, instance), 200)
	for _, prefix := range []string{"", "/projects/walk", "/projects/photos"} {
		list(prefix+registry, "layers", "tiles")
		if data := send("GET", prefix+resource, nil, 206); string(data) != "bcd" {
			t.Fatalf("range read returned %q", data)
		}
	}
	// A project URL cannot claim, replace, or unregister a global service.
	send("PUT", "/projects/photos"+registry+"/tiles", other, 405)
	send("DELETE", "/projects/walk"+registry+"/tiles", body, 405)
	send("POST", unregister, body, 200)
	for _, prefix := range []string{"", "/projects/walk", "/projects/photos"} {
		list(prefix+registry, "layers")
		send("GET", prefix+resource, nil, 404)
	}
	send("POST", register, other, 200)
	list(registry, "layers", "tiles")
}

func TestArtifactServerRegistrationChecks(t *testing.T) {
	h, token := registrationFixture(t)
	const path = "http://127.0.0.1/api/rpc/spheredim.rpc.v1.ArtifactRegistry/"
	const instance = "0123456789abcdef0123456789abcdef"
	valid := registrationBody(t, "tiles", 8200, instance)
	for _, tc := range []struct {
		name, auth string
		body       []byte
		status     int
	}{
		{"missing token", "", valid, 403},
		{"incorrect token", "Bearer " + rand.Text(), valid, 403},
		{"remote client", "Bearer " + token, valid, 403},
		{"browser origin", "Bearer " + token, valid, 403},
		{"wrong media", "Bearer " + token, valid, 415},
		{"invalid binary", "Bearer " + token, []byte{0xff}, 400},
		{"old JSON", "Bearer " + token, []byte(`{"port":8200,"instance":"0123456789abcdef0123456789abcdef"}`), 400},
		{"unknown field", "Bearer " + token, append(bytes.Clone(valid), 0x20, 1), 400},
		{"oversized body", "Bearer " + token, bytes.Repeat(valid, 64), 429},
		{"missing name", "Bearer " + token, registrationBody(t, "", 8200, instance), 400},
		{"invalid name", "Bearer " + token, registrationBody(t, "bad/name", 8200, instance), 400},
		{"zero port", "Bearer " + token, registrationBody(t, "tiles", 0, instance), 400},
		{"port too large", "Bearer " + token, registrationBody(t, "tiles", 65536, instance), 400},
		{"short instance", "Bearer " + token, registrationBody(t, "tiles", 8200, "abc"), 400},
		{"invalid hex", "Bearer " + token, registrationBody(t, "tiles", 8200, strings.ToUpper(instance)), 400},
	} {
		for _, method := range []string{"Register", "Unregister"} {
			req := httptest.NewRequest("POST", path+method, bytes.NewReader(tc.body))
			req.RemoteAddr = "127.0.0.1:12345"
			req.Header.Set("Content-Type", "application/proto")
			req.Header.Set("Connect-Protocol-Version", "1")
			req.Header.Set("Authorization", tc.auth)
			switch tc.name {
			case "wrong media":
				req.Header.Set("Content-Type", "text/plain")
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
		payload := registrationBody(t, "tiles", 8200, fmt.Sprintf("%032x", i+1))
		go func() {
			req := httptest.NewRequest("POST", "http://127.0.0.1/api/rpc/spheredim.rpc.v1.ArtifactRegistry/Register", bytes.NewReader(payload))
			req.RemoteAddr = "127.0.0.1:12345"
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Content-Type", "application/proto")
			req.Header.Set("Connect-Protocol-Version", "1")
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
