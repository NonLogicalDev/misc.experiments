package artifactclient_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/artifactclient"
)

func TestRegistrationOrigin(t *testing.T) {
	file := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(file, []byte(strings.Repeat("a", 32)), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	reject := func(url, name string) error {
		return artifactclient.ServeRegistered(ctx, http.NotFoundHandler(), url, name, file, 0)
	}
	for _, raw := range []string{
		"https://127.0.0.1", "http://example.org", "http://192.0.2.1", "http://127.0.0.1:0",
		"http://127.0.0.1:65536", "http://user@localhost", "http://localhost/path", "http://localhost/?a",
		"http://localhost/#a", "http://[::]", "http://localhost/%2f", "http://localhost:",
	} {
		if err := reject(raw, "survey"); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
	for _, name := range []string{"", "..", "a/b", "a?b", strings.Repeat("x", 161)} {
		if err := reject("http://localhost", name); err == nil {
			t.Errorf("accepted name %q", name)
		}
	}
}

func TestRegistrationLease(t *testing.T) {
	token := strings.Repeat("a", 32)
	file := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(file, []byte(token+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name      string
		replies   []int
		deletes   int32
		wantError string
	}{
		{"retry-renew-and-stop", []int{503, 200, 200}, 1, ""},
		{"conflict", []int{409}, 0, "owns this name"},
		{"lost-lease", []int{200, 409}, 0, "owns this name"},
		{"redirect", []int{307}, 0, "registration failed"},
		{"forbidden", []int{403}, 0, "registration failed"},
		{"bad-ttl", []int{200}, 1, "invalid registration response"},
		{"bad-type", []int{200}, 0, "registration failed"},
		{"bad-body", []int{200}, 0, "registration failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			var puts, deletes atomic.Int32
			var first atomic.Pointer[pb.RegisterIn]
			registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if !strings.HasPrefix(r.URL.Path, "/api/rpc/spheredim.rpc.v1.ArtifactRegistry/") || r.Header.Get("Authorization") != "Bearer "+token ||
					r.Header.Get("Content-Type") != "application/proto" || r.Header.Get("Connect-Protocol-Version") != "1" {
					t.Error("unexpected registration path or headers")
					w.WriteHeader(400)
					return
				}
				data, _ := io.ReadAll(r.Body)

				var lease pb.RegisterIn
				if proto.Unmarshal(data, &lease) != nil || lease.Name != "survey" || lease.Port == 0 || lease.Port > 65535 || !regexp.MustCompile(`^[0-9a-f]{32}$`).MatchString(lease.Instance) {
					t.Error("invalid registration body")
				}
				if !first.CompareAndSwap(nil, &lease) && !proto.Equal(first.Load(), &lease) {
					t.Error("registration changed identity")
				}
				if strings.HasSuffix(r.URL.Path, "/Unregister") {
					deletes.Add(1)
					w.Header().Set("Content-Type", "application/proto")
					w.WriteHeader(200)
					return
				}
				i := int(puts.Add(1)) - 1
				if r.Method != http.MethodPost || i >= len(tc.replies) {
					t.Error("unexpected registration request")
					w.WriteHeader(400)
					return
				}
				if status := tc.replies[i]; status != 200 {
					w.Header().Set("Location", "/redirected")
					if status == 409 {
						w.Header().Set("Content-Type", "application/json")
						w.WriteHeader(409)
						io.WriteString(w, `{"code":"already_exists","message":"claimed"}`)
						return
					}
					http.Error(w, token, status)
					return
				}
				switch tc.name {
				case "bad-ttl":
					w.Header().Set("Content-Type", "application/proto")
					w.WriteHeader(200)
					return
				case "bad-type":
					w.Header().Set("Content-Type", "application/json")
					payload, _ := proto.Marshal(&pb.RegisterOut{TtlMillis: 90})
					w.Write(payload)
					return
				case "bad-body":
					w.Header().Set("Content-Type", "application/proto")
					io.WriteString(w, `{"ttlSeconds":30}`)
					return
				}
				if i+1 == len(tc.replies) {
					res, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/file", lease.Port))
					if err != nil {
						t.Error(err)
					} else {
						defer res.Body.Close()
						if res.StatusCode != 204 {
							t.Error("handler did not serve file")
						}
					}
					cancel()
				}
				w.Header().Set("Content-Type", "application/proto")
				payload, _ := proto.Marshal(&pb.RegisterOut{TtlMillis: 90})
				w.Write(payload)
			}))
			defer registry.Close()
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/file" || r.Header.Get("Authorization") != "" {
					t.Error("unexpected file request")
				}
				w.WriteHeader(204)
			})
			err := artifactclient.ServeRegistered(ctx, handler, registry.URL, "survey", file, 0)
			if tc.wantError == "" && err != nil || tc.wantError != "" && (err == nil || !strings.Contains(err.Error(), tc.wantError) || strings.Contains(err.Error(), token)) {
				t.Errorf("unexpected error, want %q without token", tc.wantError)
			}
			if int(puts.Load()) != len(tc.replies) || deletes.Load() != tc.deletes || ctx.Err() == context.DeadlineExceeded {
				t.Errorf("unexpected lease lifecycle, %d registrations and %d withdrawals", puts.Load(), deletes.Load())
			}
		})
	}
}
