//go:build linux || darwin

package main_test

import (
	"archive/zip"
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"connectrpc.com/connect"

	pb "artifact-files/gen/spheredim/files/v1"
	services "artifact-files/gen/spheredim/files/v1/proto_files_v1connect"
)

func executable(t *testing.T) string {
	t.Helper()
	name := filepath.Join(t.TempDir(), "artifact-files")
	if data, err := exec.Command("go", "build", "-o", name, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, data)
	}
	return name
}

func TestMissingListener(t *testing.T) {
	exe := executable(t)
	file := filepath.Join(t.TempDir(), "manifest")
	if err := os.WriteFile(file, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, fd := range []string{"", "bad", "-1", "0", "1", "2"} {
		cmd := exec.CommandContext(t.Context(), exe, file)
		cmd.Env = []string{"SPHEREDIM_LISTEN_FD=" + fd}
		if err := cmd.Run(); err == nil {
			t.Errorf("started without valid descriptor %q", fd)
		}
	}
}

func command(t *testing.T, exe, manifest string, args ...string) (*exec.Cmd, string) {
	t.Helper()
	socket := filepath.Join(t.TempDir(), "sock")
	parent, err := net.ListenUnix("unix", &net.UnixAddr{Net: "unix", Name: socket})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { parent.Close() })
	file, err := parent.File()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { file.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	t.Cleanup(cancel)
	cmd := exec.CommandContext(ctx, exe, append([]string{manifest}, args...)...)
	cmd.ExtraFiles = []*os.File{file}
	cmd.Env = []string{"SPHEREDIM_LISTEN_FD=3"}
	return cmd, socket
}

func start(t *testing.T, exe, manifest string, args ...string) *http.Client {
	t.Helper()
	cmd, socket := command(t, exe, manifest, args...)
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
			t.Error(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Errorf("shutdown: %v", err)
		}
	})

	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}
	t.Cleanup(transport.CloseIdleConnections)
	client := &http.Client{Transport: transport, Timeout: 5 * time.Second}
	resp, err := client.Head("http://files/_spheredim/ready")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("readiness: %s", resp.Status)
	}
	return client
}

func TestInheritedListener(t *testing.T) {
	dir := t.TempDir()
	manifest := filepath.Join(dir, "files.json")
	if err := os.WriteFile(manifest, []byte(`{"sample":{"file":"data"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "data"), []byte("abcdef"), 0600); err != nil {
		t.Fatal(err)
	}
	client := start(t, executable(t), manifest)
	req, _ := http.NewRequest("GET", "http://files/sample", nil)
	req.Header.Set("Range", "bytes=1-3")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != http.StatusPartialContent || string(body) != "bcd" {
		t.Fatalf("read: %s %q %v", resp.Status, body, err)
	}
}

func TestCacheSize(t *testing.T) {
	exe, dir := executable(t), t.TempDir()
	manifest := filepath.Join(dir, "files.json")
	if err := os.WriteFile(manifest, []byte(`{"scan.zip":{"file":"scan.zip"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(filepath.Join(dir, "scan.zip"))
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	for _, name := range []string{"aa", "bb", "cc", "oversized"} {
		w, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(w, name); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	source, err := os.Stat(f.Name())
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"-1", "nonsense", "1XB", "18446744073709551616", "18446744073709551615MiB"} {
		cmd, _ := command(t, exe, manifest, "--cache-size="+bad)
		if err := cmd.Run(); err == nil || cmd.ProcessState == nil || cmd.ProcessState.ExitCode() <= 0 {
			t.Fatalf("invalid --cache-size=%s did not exit with an error: %v", bad, err)
		}
	}
	for size, limit := range map[string]uint64{"default": 128 << 20, "1MiB": 1 << 20, "3GB": 3_000_000_000, "3GiB": 3 << 30, "4": 4, "0": 0} {
		t.Run(size, func(t *testing.T) {
			var args []string
			if size != "default" {
				args = []string{"--cache-size=" + size}
			}
			client := start(t, exe, manifest, args...)
			rpc := services.NewFileServiceClient(client, "http://files")
			check := func(used uint64) {
				t.Helper()
				info, err := rpc.GetCacheInfo(t.Context(), connect.NewRequest(&pb.GetCacheInfoIn{}))
				if err != nil || info.Msg.LimitBytes != limit || info.Msg.UsedBytes != used {
					t.Fatalf("expected %d/%d bytes, got %v, %v", used, limit, info, err)
				}
			}
			read := func(name string, hit bool) {
				t.Helper()
				resp, err := client.Get("http://files/scan.zip/member?name=" + name)
				if err != nil {
					t.Fatal(err)
				}
				defer resp.Body.Close()
				body, err := io.ReadAll(resp.Body)
				if err != nil || resp.StatusCode != 200 || string(body) != name || (resp.Header.Get("Cache-Status") == "SphereDim; hit") != hit {
					t.Fatalf("GET %s, want hit=%t: %d %v %q %v", name, hit, resp.StatusCode, resp.Header, body, err)
				}
			}
			var raw uint64
			if uint64(source.Size()) <= limit {
				raw = uint64(source.Size())
			}
			check(0)
			read("aa", false)
			check(raw)
			read("aa", false)
			read("aa", limit != 0)
			check(raw + min(2, limit))
			if limit != 4 {
				return
			}
			read("bb", false)
			read("bb", false)
			check(4)
			read("aa", true) // Touch the older entry, making bb the next eviction.
			read("cc", false)
			read("cc", false)
			check(4)
			read("aa", true)
			read("bb", false)
			for range 3 {
				read("oversized", false)
			}
			read("aa", true)
			read("cc", true)
			check(4)
		})
	}
}

func TestMaxMemberSize(t *testing.T) {
	exe, dir := executable(t), t.TempDir()
	manifest := filepath.Join(dir, "files.json")
	const spec = `{"scan.zip":{"file":"scan.zip"},"model.obj":{"file":"scan.zip","entry":"model.obj"}}`
	if err := os.WriteFile(manifest, []byte(spec), 0600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(filepath.Join(dir, "scan.zip"))
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(file)
	for name, method := range map[string]uint16{"model.obj": zip.Deflate, "stored": zip.Store} {
		w, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: method})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(make([]byte, 1024)); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	for size, allowed := range map[string]bool{"0": false, "1023": false, "1KiB": true, "128MiB": true} {
		t.Run(size, func(t *testing.T) {
			client := start(t, exe, manifest, "--max-member-size="+size, "--cache-size=0")
			rpc := services.NewFileServiceClient(client, "http://files")
			info, err := rpc.Inspect(t.Context(), connect.NewRequest(&pb.InspectIn{Path: "scan.zip"}))
			if err != nil || len(info.Msg.Members) != 2 {
				t.Fatalf("Inspect: %v %v", info, err)
			}
			for _, row := range info.Msg.Members {
				readable := row.Name == "stored" || allowed
				if (row.Href != "") != readable {
					t.Fatalf("Inspect: unexpected link for %s: %q", row.Name, row.Href)
				}
				req, _ := http.NewRequest("GET", "http://files/scan.zip/member?name="+row.Name, nil)
				req.Header.Set("Range", "bytes=1020-")
				resp, err := client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				body, err := io.ReadAll(resp.Body)
				resp.Body.Close()
				if err != nil || (readable && (resp.StatusCode != 206 || len(body) != 4)) || (!readable && resp.StatusCode != 404) {
					t.Fatalf("GET %s: %d, %d bytes, %v", row.Name, resp.StatusCode, len(body), err)
				}
			}
			head, err := client.Head("http://files/model.obj")
			if err != nil {
				t.Fatal(err)
			}
			head.Body.Close()
			if (allowed && (head.StatusCode != 200 || head.ContentLength != 1024)) || (!allowed && head.StatusCode != 503) {
				t.Fatalf("HEAD manifest entry: %d, %d bytes", head.StatusCode, head.ContentLength)
			}
			_, err = rpc.DescribeChunks(t.Context(), connect.NewRequest(&pb.DescribeChunksIn{Path: "model.obj"}))
			if (allowed && err != nil) || (!allowed && connect.CodeOf(err) != connect.CodeUnavailable) {
				t.Fatalf("DescribeChunks: %v", err)
			}
		})
	}
}

func TestMetadataTTL(t *testing.T) {
	exe, dir := executable(t), t.TempDir()
	manifest := filepath.Join(dir, "files.json")
	if err := os.WriteFile(manifest, []byte(`{"file":{"file":"data"},"tree":{"directory":"."}}`), 0600); err != nil {
		t.Fatal(err)
	}
	for _, ttl := range []string{"-1s", "bad"} {
		cmd, _ := command(t, exe, manifest, "--metadata-ttl="+ttl)
		if err := cmd.Run(); err == nil || cmd.ProcessState == nil || cmd.ProcessState.ExitCode() <= 0 {
			t.Fatalf("expected invalid TTL %s to fail, got %v", ttl, err)
		}
	}
	for _, tc := range []struct {
		name string
		args []string
	}{
		{"default", nil},
		{"disabled cache", []string{"--metadata-ttl=60s", "--cache-size=0"}},
		{"pinned", []string{"--metadata-ttl=300ms"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(dir, "data")
			if err := os.WriteFile(path, []byte("before"), 0600); err != nil {
				t.Fatal(err)
			}
			client := start(t, exe, manifest, tc.args...)
			check := func(key, want string) {
				t.Helper()
				resp, err := client.Get("http://files/" + key)
				if err != nil {
					t.Fatal(err)
				}
				defer resp.Body.Close()
				data, err := io.ReadAll(resp.Body)
				if err != nil || resp.StatusCode != 200 || string(data) != want {
					t.Fatalf("GET %s: %d %q %v, want %q", key, resp.StatusCode, data, err, want)
				}
			}
			check("file", "before")
			check("tree/data", "before")
			if err := os.Rename(path, path+".old"); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("after"), 0600); err != nil {
				t.Fatal(err)
			}
			if tc.name == "pinned" {
				check("file", "before")
			}
			check("tree/data", "after")
			if tc.name == "pinned" {
				time.Sleep(350 * time.Millisecond)
			}
			check("file", "after")
		})
	}
}
