package main_test

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"connectrpc.com/connect"
	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	api "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1/proto_rpc_v1connect"
)

// The proxy starts the test executable as a minimal HTTP addon. A headless
// build needs no external addon binaries to exercise the public protocol.
func remoteAddon(t *testing.T, fd string) {
	n, err := strconv.Atoi(fd)
	if err != nil {
		t.Fatal(err)
	}
	file := os.NewFile(uintptr(n), "listener")
	listener, err := net.FileListener(file)
	file.Close()
	if err != nil {
		t.Fatal(err)
	}
	payload := "[" + os.Args[len(os.Args)-1] + "]"
	mux := http.NewServeMux()
	mux.HandleFunc("HEAD /_spheredim/ready", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })
	mux.HandleFunc("GET /tile.bin", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			http.Error(w, "credentials reached addon", 400)
			return
		}
		http.ServeContent(w, r, "tile.bin", time.Time{}, strings.NewReader(payload))
	})
	server := http.Server{Handler: mux}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM)
	defer stop()
	go func() { <-ctx.Done(); server.Close() }()
	if err := server.Serve(listener); err != http.ErrServerClosed {
		t.Fatal(err)
	}
}

func TestRemoteArtifactPeers(t *testing.T) {
	if len(os.Args) >= 3 && os.Args[len(os.Args)-2] == "test-addon" {
		remoteAddon(t, os.Getenv("SPHEREDIM_LISTEN_FD"))
		return
	}
	if runtime.GOOS != "linux" {
		t.Skip("requires Linux loopback aliases")
	}
	const first, second = "127.0.0.2", "127.0.0.3"
	port := "0"
	for _, ip := range []string{"127.0.0.1", first, second} {
		l, err := net.Listen("tcp4", ip+":"+port)
		if err != nil {
			t.Skipf("loopback address unavailable: %v", err)
		}
		port = strconv.Itoa(l.Addr().(*net.TCPAddr).Port)
		l.Close()
	}
	dir := t.TempDir()
	write := func(name string, data []byte) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	start := func(bin string, args ...string) func() {
		t.Helper()
		cmd := exec.Command(".local/bin/"+bin, args...)
		cmd.Stderr = os.Stderr
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		stop := sync.OnceFunc(func() {
			cmd.Process.Signal(syscall.SIGTERM)
			select {
			case err := <-done:
				if err != nil && bin == "spheredim-artifact-server" {
					t.Errorf("%s: %v", bin, err)
				}
			case <-time.After(5 * time.Second):
				cmd.Process.Kill()
				<-done
				t.Errorf("%s did not stop", bin)
			}
		})
		t.Cleanup(stop)
		return stop
	}
	root := filepath.Join(dir, "project")
	write("project.proto.json", []byte(`{"id":"remote"}`))
	if out, err := exec.Command(".local/bin/spheredim", "init", dir, root).CombinedOutput(); err != nil {
		t.Fatalf("init: %v %s", err, out)
	}
	addr := "127.0.0.1:" + port
	base := "http://" + addr
	start("spheredim", "serve", root, "--addr", addr)
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	peer := func(id, ip string) func() {
		cfg := fmt.Sprintf(`{"implementations":[{"name":"tiles",
		  "argv":[%q,"-test.run=^TestRemoteArtifactPeers$","--","test-addon",%q]}]}`, self, id)
		return start("spheredim-artifact-server", "--server", base, "--listen", ip, "--port", port,
			"--id", id, write(id+".json", []byte(cfg)))
	}
	client := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{}}
	defer client.CloseIdleConnections()
	check := func(name string, status int) {
		t.Helper()
		req, _ := http.NewRequest("GET", base+"/api/resources/"+name+"/tile.bin", nil)
		req.Header.Set("Range", "bytes=1-4")
		req.Header.Set("Authorization", "Bearer browser")
		req.Header.Set("Cookie", "sid=browser")
		for deadline := time.Now().Add(8 * time.Second); ; time.Sleep(30 * time.Millisecond) {
			res, err := client.Do(req)
			if err == nil {
				body, readErr := io.ReadAll(res.Body)
				res.Body.Close()
				if res.StatusCode == status {
					if readErr != nil || status == 206 && (string(body) != name || res.Header.Get("Content-Range") != "bytes 1-4/6") {
						t.Fatalf("%s returned %q (%v), range %q", name, body, readErr, res.Header.Get("Content-Range"))
					}
					return
				}
				err = fmt.Errorf("HTTP %d", res.StatusCode)
			}
			if time.Now().After(deadline) {
				t.Fatalf("%s: want HTTP %d, got %v", name, status, err)
			}
		}
	}

	stopEast := peer("east", first)
	stopWest := peer("west", second)
	check("east", 206)
	check("west", 206)
	registry := api.NewArtifactRegistryClient(client, base+"/api/rpc")
	claim := connect.NewRequest(&pb.RegisterIn{Name: "east", Port: 12345, Instance: strings.Repeat("f", 32)})
	if _, err := registry.Register(t.Context(), claim); connect.CodeOf(err) != connect.CodeAlreadyExists {
		t.Fatalf("expected a conflicting registration, got %v", err)
	}
	check("east", 206)
	stopEast()
	check("east", 404)
	check("west", 206)
	stopWest()
	check("west", 404)
}
