package service_test

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"encoding/json"
	"hash/crc32"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"connectrpc.com/connect"

	pb "artifact-files/gen/spheredim/files/v1"
	services "artifact-files/gen/spheredim/files/v1/proto_files_v1connect"
	"artifact-files/internal/service"
)

func published(t *testing.T, key string, spec map[string]string) *service.Service {
	t.Helper()
	data, err := json.Marshal(map[string]any{key: spec})
	if err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(t.TempDir(), "files.json")
	if err = os.WriteFile(manifest, data, 0600); err != nil {
		t.Fatal(err)
	}
	h, err := service.Open(manifest)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func inspectFile(t *testing.T, file *os.File, key, entry string) *pb.InspectOut {
	t.Helper()
	spec := map[string]string{"file": file.Name()}
	if entry != "" {
		spec["entry"] = entry
	}
	s := httptest.NewServer(published(t, key, spec).Handler())
	defer s.Close()
	c := services.NewFileServiceClient(s.Client(), s.URL)
	out, err := c.Inspect(t.Context(), connect.NewRequest(&pb.InspectIn{Path: key}))
	if err != nil {
		t.Fatal(err)
	}
	return out.Msg
}

func runOperation(t *testing.T, file *os.File, key, entry, request, interval string, status int) *httptest.ResponseRecorder {
	t.Helper()
	method, op, ok := strings.Cut(request, " ")
	if !ok {
		method, op = "GET", request
	}
	uri := "/" + key
	if op != "" {
		uri += "/" + op
	}
	r := httptest.NewRequest(method, uri, nil)
	if interval != "" {
		r.Header.Set("Range", interval)
	}
	w := httptest.NewRecorder()
	spec := map[string]string{"file": file.Name(), "artifactType": "org.example.v1/Scan"}
	if entry != "" {
		spec["entry"] = entry
	}
	published(t, key, spec).Handler().ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("%s %s: got %d %s, want %d", key, request, w.Code, w.Body, status)
	}
	return w
}

func TestArchiveOperations(t *testing.T) {
	file, err := os.Create(filepath.Join(t.TempDir(), "package"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	pack := zip.NewWriter(file)
	for _, name := range []string{"folder/", "A & B/image.png", "compressed", "duplicate", "duplicate", "other"} {
		header := zip.FileHeader{Name: name}
		if name == "compressed" {
			header.Method = zip.Deflate
		}
		out, err := pack.CreateHeader(&header)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasSuffix(name, "/") {
			if _, err := out.Write([]byte("abcdef")); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := pack.Close(); err != nil {
		t.Fatal(err)
	}

	info := inspectFile(t, file, "model.usdz", "")
	if len(info.Members) != 4 ||
		info.Members[0].Name != "A & B/image.png" || info.Members[1].Href != "" || info.Members[2].Href != "" {
		t.Fatal(info)
	}
	link := info.Members[0].Href
	w := runOperation(t, file, "model.usdz", "", link, "bytes=1-3", 206)
	if w.Header().Get("Content-Range") != "bytes 1-3/6" || w.Header().Get("Content-Type") != "image/png" ||
		w.Header().Get("X-SphereDim-Artifact-Type") != "" || w.Body.String() != "bcd" {
		t.Fatalf("%v %q", w.Header(), w.Body.String())
	}
	w = runOperation(t, file, "model.usdz", "", "HEAD "+link, "bytes=-2", 206)
	if w.Body.Len() != 0 || w.Header().Get("Content-Length") != "2" {
		t.Fatalf("HEAD: %v %q", w.Header(), w.Body.String())
	}
	runOperation(t, file, "model.usdz", "", link, "bytes=6-", 416)
	for _, name := range []string{"compressed", "duplicate", "missing", "folder%2F"} {
		runOperation(t, file, "model.usdz", "", "member?name="+name, "", 404)
	}
	runOperation(t, file, "model.usdz", "", "member?name=other&name=other", "", 400)
	const entry = "A & B/image.png"
	w = runOperation(t, file, "one.zip", entry, "", "bytes=4-55", 206)
	if w.Body.String() != "ef" ||
		w.Header().Get("X-SphereDim-Artifact-Type") != "org.example.v1/Scan" {
		t.Fatalf("entry: %v %q", w.Header(), w.Body.String())
	}
	runOperation(t, file, "one.zip", entry, "member?name=other", "", 404)
	info = inspectFile(t, file, "one.zip", entry)
	if len(info.Members) != 0 || info.Bytes != 6 {
		t.Fatal(info)
	}
}

func TestDeflatedMembers(t *testing.T) {
	file, err := os.Create(filepath.Join(t.TempDir(), "scan.zip"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	pack := zip.NewWriter(file)
	const poses = `{"positions":[[0,1,2],[3,4,5]]}`
	for _, name := range []string{"A & B/poses.json", "photo.jpg", "mesh.obj", "duplicate", "duplicate"} {
		out, err := pack.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := out.Write([]byte(poses)); err != nil {
			t.Fatal(err)
		}
	}
	if err := pack.Close(); err != nil {
		t.Fatal(err)
	}
	info := inspectFile(t, file, "scan.zip", "")
	if len(info.Members) != 4 || info.Members[3].Href != "" {
		t.Fatal(info)
	}
	for i, mime := range []string{"application/json", "image/jpeg", "model/obj"} {
		member := info.Members[i]
		if member.Href != "member?name="+url.QueryEscape(member.Name) || member.GetBytes() != uint64(len(poses)) {
			t.Fatal(member)
		}
		w := runOperation(t, file, "scan.zip", "", "HEAD "+member.Href, "bytes=-3", 206)
		if w.Body.Len() != 0 || w.Header().Get("Content-Length") != "3" {
			t.Fatalf("HEAD: %v", w.Header())
		}
		w = runOperation(t, file, "scan.zip", "", member.Href, "bytes=4-7", 206)
		if w.Header().Get("Content-Type") != mime || w.Body.String() != poses[4:8] {
			t.Fatalf("GET: %v %q", w.Header(), w.Body.String())
		}
	}
	runOperation(t, file, "scan.zip", "", "member?name=duplicate", "", 404)
	runOperation(t, file, "scan.zip", "", info.Members[1].Href, "bytes=100-", 416)
	entry := info.Members[0].Name
	w := runOperation(t, file, "view.json", entry, "", "", 200)
	if w.Body.String() != poses || inspectFile(t, file, "view.json", entry).GetPositions() != 2 {
		t.Fatal("manifest entry did not expose the decompressed JSON")
	}
}

func TestRejectUnsafeDeflate(t *testing.T) {
	file, err := os.Create(filepath.Join(t.TempDir(), "scan.zip"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	var raw bytes.Buffer
	writer, err := flate.NewWriter(&raw, flate.DefaultCompression)
	if err != nil {
		t.Fatal(err)
	}
	data := []byte("abcdef")
	if _, err := writer.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	pack := zip.NewWriter(file)
	names := []string{"encrypted", "large", "link", "../escape", "C:/unsafe", "bad-crc", "zero-crc", "short", "long"}
	for _, name := range names {
		header := zip.FileHeader{Name: name, Method: zip.Deflate, CRC32: crc32.ChecksumIEEE(data),
			CompressedSize64: uint64(raw.Len()), UncompressedSize64: uint64(len(data))}
		switch name {
		case "encrypted":
			header.Flags = 1
		case "large":
			header.UncompressedSize64 = 96<<20 + 1
		case "link":
			header.SetMode(os.ModeSymlink | 0777)
		case "bad-crc":
			header.CRC32++
		case "zero-crc":
			header.CRC32 = 0
		case "short":
			header.UncompressedSize64--
		case "long":
			header.UncompressedSize64++
		}
		out, err := pack.CreateRaw(&header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := out.Write(raw.Bytes()); err != nil {
			t.Fatal(err)
		}
	}
	if err := pack.Close(); err != nil {
		t.Fatal(err)
	}
	for _, row := range inspectFile(t, file, "scan.zip", "").Members {
		switch row.Name {
		case "encrypted", "large", "link", "../escape", "C:/unsafe":
			if row.Href != "" {
				t.Fatalf("unsafe link: %v", row)
			}
		}
	}
	for _, name := range names {
		runOperation(t, file, "scan.zip", "", "member?name="+url.QueryEscape(name), "bytes=0-1", 404)
		runOperation(t, file, "view.bin", name, "", "", 503)
	}
}

func TestPLYHeader(t *testing.T) {
	name := filepath.Join(t.TempDir(), "points.ply")
	if err := os.WriteFile(name, []byte("ply\nformat ascii 1.0\nelement vertex 0\nend_header\n"), 0600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	info := inspectFile(t, file, "points.ply", "")
	if len(info.Header) != 3 || info.Header[0] != "ply" {
		t.Fatal(info)
	}
}

func TestUnusableArchiveEntries(t *testing.T) {
	file, err := os.Create(filepath.Join(t.TempDir(), "package"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	pack := zip.NewWriter(file)
	for _, header := range []zip.FileHeader{
		{Name: "encrypted", Flags: 1},
		{Name: "mismatch", CompressedSize64: 1},
		{Name: "past-end", CompressedSize64: 1 << 30, UncompressedSize64: 1 << 30},
	} {
		if _, err := pack.CreateRaw(&header); err != nil {
			t.Fatal(err)
		}
	}
	if err := pack.Close(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"encrypted", "mismatch", "past-end"} {
		runOperation(t, file, "model.usdz", "", "member?name="+name, "", 404)
		runOperation(t, file, "view.bin", name, "", "", 503)
	}
}

func TestRepeatedArchiveReadsFollowSourceReplacement(t *testing.T) {
	dir := t.TempDir()
	filename := filepath.Join(dir, "capture.zip")
	write := func(data string) {
		t.Helper()
		f, err := os.CreateTemp(dir, "capture-")
		if err != nil {
			t.Fatal(err)
		}
		z := zip.NewWriter(f)
		w, err := z.Create("view.json")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write([]byte(data)); err != nil {
			t.Fatal(err)
		}
		if err = z.Close(); err != nil {
			t.Fatal(err)
		}
		if err = f.Close(); err != nil {
			t.Fatal(err)
		}
		if old, err := os.Stat(filename); err == nil {
			if err = os.Chtimes(f.Name(), old.ModTime(), old.ModTime()); err != nil {
				t.Fatal(err)
			}
		}
		if err = os.Rename(f.Name(), filename); err != nil {
			t.Fatal(err)
		}
	}
	write("abcdef")
	h := published(t, "capture.zip", map[string]string{"file": filename}).Handler()
	read := func(want string, hit bool) {
		t.Helper()
		r := httptest.NewRequest("GET", "/capture.zip/member?name=view.json", nil)
		r.Header.Set("Range", "bytes=2-4")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 206 || w.Body.String() != want || (w.Header().Get("Cache-Status") == "SphereDim; hit") != hit {
			t.Fatalf("GET: %d %v %q", w.Code, w.Header(), w.Body.String())
		}
	}
	read("cde", false)
	read("cde", false)
	read("cde", true)
	write("uvwxyz")
	read("wxy", false)
	if err := os.Remove(filename); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/capture.zip/member?name=view.json", nil))
	if w.Code == 200 {
		t.Fatal("served a removed source")
	}
}
