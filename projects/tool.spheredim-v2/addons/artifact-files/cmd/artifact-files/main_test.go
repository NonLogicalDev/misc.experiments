//go:build linux || darwin

package main_test

import (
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

func TestInheritedListener(t *testing.T) {
	dir := t.TempDir()
	manifest := filepath.Join(dir, "files.json")
	if err := os.WriteFile(manifest, []byte(`{"sample":{"file":"data"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "data"), []byte("abcdef"), 0600); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "sock")
	parent, err := net.ListenUnix("unix", &net.UnixAddr{Net: "unix", Name: socket})
	if err != nil {
		t.Fatal(err)
	}
	defer parent.Close()
	file, err := parent.File()
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, executable(t), manifest)
	cmd.ExtraFiles = []*os.File{file}
	cmd.Env = []string{"SPHEREDIM_LISTEN_FD=3"}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
			t.Error(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Errorf("shutdown: %v", err)
		}
	}()

	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 5 * time.Second}
	resp, err := client.Head("http://files/_spheredim/ready")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("readiness: %s", resp.Status)
	}
	req, _ := http.NewRequest("GET", "http://files/sample", nil)
	req.Header.Set("Range", "bytes=1-3")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != http.StatusPartialContent || string(body) != "bcd" {
		t.Fatalf("read: %s %q %v", resp.Status, body, err)
	}
}
