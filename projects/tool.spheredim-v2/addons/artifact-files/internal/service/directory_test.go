//go:build linux || darwin

package service_test

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"connectrpc.com/connect"
	"golang.org/x/sys/unix"

	pb "artifact-files/gen/spheredim/files/v1"
	services "artifact-files/gen/spheredim/files/v1/proto_files_v1connect"
)

func TestDirectory(t *testing.T) {
	root := t.TempDir()
	tiles := filepath.Join(root, "tiles")
	for _, err := range []error{
		os.Mkdir(tiles, 0700),
		os.WriteFile(filepath.Join(root, "stage.usda"), []byte("#usda 1.0"), 0600),
		os.WriteFile(filepath.Join(tiles, "part.bin"), []byte("abcdef"), 0600),
		os.Symlink(tiles, filepath.Join(root, "link")),
		os.Symlink("stage.usda", filepath.Join(root, "alias")),
		unix.Mkfifo(filepath.Join(root, "fifo"), 0600),
	} {
		if err != nil {
			t.Fatal(err)
		}
	}

	const kind = "org.example.v1/Scan"
	const header = "X-SphereDim-Artifact-Type"
	handler := published(t, "scan", map[string]string{"directory": root, "artifactType": kind}).Handler()
	srv := httptest.NewServer(handler)
	defer srv.Close()
	c := services.NewFileServiceClient(srv.Client(), srv.URL)
	list := func(key string) (*pb.ListDirectoryOut, error) {
		res, err := c.ListDirectory(t.Context(), connect.NewRequest(&pb.ListDirectoryIn{Path: key}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}
	request := func(rel, interval string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/scan/"+rel, nil)
		if interval != "" {
			r.Header.Set("Range", interval)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}

	listing, err := list("scan")
	if err != nil || len(listing.Children) != 2 || listing.Children[0].Name != "stage.usda" || listing.Children[0].ContentType != "model/vnd.usda" || listing.Children[1].Name != "tiles" || !listing.Children[1].Directory {
		t.Fatal(listing, err)
	}
	if nested, err := list("scan/tiles"); err != nil || len(nested.Children) != 1 {
		t.Fatal(nested, err)
	}
	if _, err := list("scan/link"); err == nil {
		t.Fatal("followed directory symlink")
	}
	if w := request("tiles/part.bin", "bytes=1-3"); w.Code != 206 || w.Body.String() != "bcd" || w.Header().Get(header) != "" {
		t.Fatalf("nested range: %d %v %s", w.Code, w.Header(), w.Body)
	}
	if w := request("tiles/part.bin", ""); w.Code != 200 || w.Body.String() != "abcdef" {
		t.Fatalf("cached child: %d %s", w.Code, w.Body)
	}
	stats, err := c.GetCacheInfo(t.Context(), connect.NewRequest(&pb.GetCacheInfoIn{}))
	if err != nil || stats.Msg.GetSourceBytes() != 6 || stats.Msg.GetHitBytes() != 6 {
		t.Fatal(stats, err)
	}
	if err := os.Rename(filepath.Join(tiles, "part.bin"), filepath.Join(tiles, "old")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../stage.usda", filepath.Join(tiles, "part.bin")); err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"tiles/part.bin", "link/part.bin", "alias", "fifo", "../stage.usda", "tiles/../stage.usda", "/stage.usda", "tiles//part.bin", "missing"} {
		if w := request(rel, ""); w.Code == 200 || w.Code == 206 {
			t.Errorf("%q returned %d", rel, w.Code)
		}
	}
}

// A concurrent replacement may yield the original file or a missed lookup.
// The symlink target is never a valid result.
func TestDirectoryConcurrentRename(t *testing.T) {
	root, outside := t.TempDir(), t.TempDir()
	current := filepath.Join(root, "tiles")
	saved := filepath.Join(root, "saved")
	if err := os.Mkdir(current, 0700); err != nil {
		t.Fatal(err)
	}
	for dir, data := range map[string]string{current: "inside", outside: "outside"} {
		if err := os.WriteFile(filepath.Join(dir, "part"), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	handler := published(t, "scan", map[string]string{"directory": root}).Handler()
	done := make(chan error, 1)
	go func() {
		for range 50 {
			for _, err := range []error{
				os.Rename(current, saved), os.Symlink(outside, current),
				os.Remove(current), os.Rename(saved, current),
			} {
				if err != nil {
					done <- err
					return
				}
			}
		}
		done <- nil
	}()
	for range 100 {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", "/scan/tiles/part", nil))
		if w.Code != 404 && (w.Code != 200 || w.Body.String() != "inside") {
			t.Errorf("concurrent read: %d %s", w.Code, w.Body)
			break
		}
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
