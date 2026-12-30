package artifactclient_test

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"regexp"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/artifactclient"
)

func TestRegistrationOrigin(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	reject := func(url, name string) error {
		return artifactclient.ServeRegistered(ctx, http.NotFoundHandler(), url, "", 0, artifactclient.Registration{ID: name})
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
	reg := artifactclient.Registration{ID: "survey"}
	for _, ip := range []string{"0.0.0.0", "::", "224.0.0.1", "localhost", "127.0.0.1:80"} {
		if err := artifactclient.ServeRegistered(ctx, http.NotFoundHandler(), "http://example.org", ip, 0, reg); err == nil {
			t.Errorf("accepted listen address %q", ip)
		}
	}
	for _, origin := range []string{"http://example.org", "http://192.0.2.1:5189"} {
		if err := artifactclient.ServeRegistered(ctx, http.NotFoundHandler(), origin, "127.0.0.1", 0, reg); err != nil {
			t.Error(err)
		}
	}
	reg.Description = strings.Repeat("x", 64<<10)
	if err := artifactclient.ServeRegistered(ctx, http.NotFoundHandler(), "http://localhost", "", 0, reg); err == nil {
		t.Error("accepted an oversized registration")
	}
}

func TestRegistrationLease(t *testing.T) {
	for _, tc := range []struct {
		name      string
		replies   []int
		deletes   int32
		wantError string
	}{
		{"force-retry-renew-and-stop", []int{503, 200, 200}, 1, ""},
		{"conflict", []int{409}, 0, "owns this ID"},
		{"lost-lease", []int{200, 409}, 0, "owns this ID"},
		{"redirect", []int{307}, 0, "registration failed"},
		{"forbidden", []int{403}, 0, "registration failed"},
		{"bad-ttl", []int{200}, 1, "invalid registration response"},
		{"bad-type", []int{200}, 0, "registration failed"},
		{"bad-body", []int{200}, 0, "registration failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			force := tc.name == "force-retry-renew-and-stop"
			listen, source := "", "127.0.0.1"
			if force && runtime.GOOS == "linux" {
				listen, source = "127.0.0.2", "127.0.0.2"
			}
			var puts, deletes atomic.Int32
			var first atomic.Pointer[pb.RegisterIn]
			registry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				peer, _, _ := net.SplitHostPort(r.RemoteAddr)
				if peer != source || !strings.HasPrefix(r.URL.Path, "/api/rpc/spheredim.rpc.v1.ArtifactRegistry/") || r.Header.Get("Authorization") != "" ||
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
				// The first call fails transiently. The second claims the ID.
				if lease.Force != (force && puts.Load() < 2) {
					t.Errorf("unexpected force on request after %d registrations", puts.Load())
				}
				lease.Force = false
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
					http.Error(w, http.StatusText(status), status)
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
					res, err := http.Get(fmt.Sprintf("http://%s:%d/file", source, lease.Port))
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
			err := artifactclient.ServeRegistered(ctx, handler, registry.URL, listen, 0, artifactclient.Registration{ID: "survey", Force: force})
			if tc.wantError == "" && err != nil || tc.wantError != "" && (err == nil || !strings.Contains(err.Error(), tc.wantError)) {
				t.Errorf("unexpected error %v, want %q", err, tc.wantError)
			}
			if int(puts.Load()) != len(tc.replies) || deletes.Load() != tc.deletes || ctx.Err() == context.DeadlineExceeded {
				t.Errorf("unexpected lease lifecycle, %d registrations and %d withdrawals", puts.Load(), deletes.Load())
			}
		})
	}
}
