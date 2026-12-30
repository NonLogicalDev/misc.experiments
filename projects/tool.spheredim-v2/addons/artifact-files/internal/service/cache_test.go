package service_test

import (
	"archive/zip"
	"bytes"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"

	pb "artifact-files/gen/spheredim/files/v1"
	"artifact-files/internal/service"
)

func cacheInfo(t *testing.T, h *service.Service) *pb.GetCacheInfoOut {
	t.Helper()
	out, err := h.GetCacheInfo(t.Context(), connect.NewRequest(&pb.GetCacheInfoIn{}))
	if err != nil {
		t.Fatal(err)
	}
	return out.Msg
}

func checkRead(t *testing.T, h *service.Service, path, interval string, want []byte) {
	t.Helper()
	r := httptest.NewRequest("GET", path, nil)
	code := 200
	if interval != "" {
		r.Header.Set("Range", interval)
		code = 206
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != code || !bytes.Equal(w.Body.Bytes(), want) {
		t.Errorf("%s %s: got %d, %d bytes, expected %d, %d bytes", path, interval, w.Code, w.Body.Len(), code, len(want))
	}
}

func TestConcurrentRangeReads(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mesh.ply")
	data := bytes.Repeat([]byte("abcdefg"), 300000)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	h := published(t, "mesh", map[string]string{"file": path})
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			checkRead(t, h, "/mesh", "bytes=100-199", data[100:200])
		}()
	}
	wg.Wait()
	first := cacheInfo(t, h)
	if first.GetSourceBytes() == 0 || first.GetSourceBytes() >= uint64(len(data)) || first.GetHitBytes() != 700 {
		t.Fatalf("expected one partial source read and seven hits, got %v", first)
	}
	checkRead(t, h, "/mesh", "", data)
	full := cacheInfo(t, h)
	checkRead(t, h, "/mesh", "bytes=100000-1000000", data[100000:1000001])
	if after := cacheInfo(t, h); after.GetSourceBytes() != uint64(len(data)) || after.GetHitBytes() != full.GetHitBytes()+900001 {
		t.Fatalf("overlapping ranges fetched twice: %v", after)
	}
}

func TestFileCacheEvictionAndInvalidation(t *testing.T) {
	root := t.TempDir()
	write := func(name, text string) string {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	a := write("a", "abcde")
	write("b", "fghij")
	manifest := write("files.json", `{"a":{"file":"a"},"b":{"file":"b"}}`)
	h, err := service.OpenWithLimits(manifest, service.Limits{CacheBytes: 8})
	if err != nil {
		t.Fatal(err)
	}
	checkRead(t, h, "/a", "", []byte("abcde"))
	checkRead(t, h, "/a", "bytes=2-3", []byte("cd"))
	checkRead(t, h, "/b", "", []byte("fghij"))
	checkRead(t, h, "/a", "", []byte("abcde"))
	if info := cacheInfo(t, h); info.UsedBytes != 5 || info.GetSourceBytes() != 15 || info.GetHitBytes() != 2 {
		t.Fatal(info)
	}
	write("a", "12345")
	stamp := time.Unix(1000, 0)
	if err := os.Chtimes(a, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	checkRead(t, h, "/a", "", []byte("12345"))
	write("a", "6789")
	if err := os.Chtimes(a, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	checkRead(t, h, "/a", "", []byte("6789"))
}

func TestArchiveCacheSharedWithInspect(t *testing.T) {
	var data bytes.Buffer
	z := zip.NewWriter(&data)
	for name, method := range map[string]uint16{"mesh": zip.Store, "texture": zip.Deflate} {
		w, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: method})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte("abcdefg")); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "scan")
	if err := os.WriteFile(path, data.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(filepath.Dir(path), "files.json")
	if err := os.WriteFile(manifest, []byte(`{"scan.usdz":{"file":"scan"},"scan.zip":{"file":"scan"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	limits := service.DefaultLimits()
	limits.MetadataTTL = time.Second
	h, err := service.OpenWithLimits(manifest, limits)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"scan.usdz", "scan.zip"} {
		if _, err := h.Inspect(t.Context(), connect.NewRequest(&pb.InspectIn{Path: key})); err != nil {
			t.Fatal(err)
		}
		if key == "scan.usdz" {
			// Later HTTP and RPC reads must reuse the descriptor from Inspect.
			if err := os.Rename(path, path+".old"); err != nil {
				t.Fatal(err)
			}
		}
		before := cacheInfo(t, h)
		checkRead(t, h, "/"+key+"/member?name=mesh", "bytes=3-5", []byte("def"))
		if key == "scan.zip" {
			checkRead(t, h, "/scan.zip/member?name=texture", "", []byte("abcdefg"))
		}
		if after := cacheInfo(t, h); before.GetSourceBytes() != uint64(data.Len()) || after.GetSourceBytes() != before.GetSourceBytes() || after.GetHitBytes() <= before.GetHitBytes() {
			t.Fatalf("%s: expected Inspect to warm archive, got %v, then %v", key, before, after)
		}
	}
}

func TestPinnedFileChangeOnMiss(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "data")
	manifest := filepath.Join(dir, "files.json")
	if err := os.WriteFile(manifest, []byte(`{"sample":{"file":"data"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	old := bytes.Repeat([]byte("a"), 1<<20)
	if err := os.WriteFile(path, old, 0600); err != nil {
		t.Fatal(err)
	}
	limits := service.DefaultLimits()
	limits.MetadataTTL = time.Second
	h, err := service.OpenWithLimits(manifest, limits)
	if err != nil {
		t.Fatal(err)
	}
	checkRead(t, h, "/sample", "bytes=0-7", old[:8])
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	// A cold range still reads from the original descriptor after a rename.
	checkRead(t, h, "/sample", "bytes=-8", old[:8])
	if err := os.WriteFile(path+".old", bytes.Repeat([]byte("b"), len(old)+1), 0600); err != nil {
		t.Fatal(err)
	}
	// A warm range does not revalidate. A miss must reject changed bytes
	// before they can be appended to any already-sent portion of the file.
	checkRead(t, h, "/sample", "bytes=0-7", old[:8])
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/sample", nil))
	if !bytes.HasPrefix(old, w.Body.Bytes()) || w.Body.Len() == len(old) {
		t.Fatalf("mixed or stale read after in-place write: %d bytes", w.Body.Len())
	}
	checkRead(t, h, "/sample", "", []byte("replacement"))
}
