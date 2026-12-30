//go:build linux || darwin

package service

import (
	"net/http"
	"sort"

	"golang.org/x/sys/unix"

	pb "artifact-files/gen/spheredim/files/v1"
	"artifact-files/internal/store"
)

func (m *Service) serveDirectory(w http.ResponseWriter, r *http.Request, root, rel, kind string) {
	file, err := store.OpenChild(root, rel)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || (!info.IsDir() && !info.Mode().IsRegular()) {
		http.NotFound(w, r)
		return
	}
	if info.Mode().IsRegular() {
		m.serveFile(w, r, &store.File{File: file, Info: info}, info.Name(), store.ContentType(info.Name()), "")
		return
	}
	if r.Method != http.MethodHead {
		http.NotFound(w, r)
		return
	}
	if rel != "" || kind == "" {
		kind = store.Namespace + "Directory"
	}
	w.Header().Set("X-SphereDim-Artifact-Type", kind)
}

func listDirectory(root, rel string) (*pb.ListDirectoryOut, error) {
	file, err := store.OpenChild(root, rel)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	fd := int(file.Fd())
	names, err := file.Readdirnames(-1)
	if err != nil {
		return nil, err
	}
	sort.Strings(names)
	result := &pb.ListDirectoryOut{}
	for _, name := range names {
		var st unix.Stat_t
		if !store.ValidPath(name) || unix.Fstatat(fd, name, &st, unix.AT_SYMLINK_NOFOLLOW) != nil {
			continue
		}
		switch st.Mode & unix.S_IFMT {
		case unix.S_IFDIR:
			result.Children = append(result.Children, &pb.ListDirectoryOut_Child{Name: name, Directory: true})
		case unix.S_IFREG:
			result.Children = append(result.Children, &pb.ListDirectoryOut_Child{Name: name, ContentType: store.ContentType(name)})
		}
	}
	return result, nil
}
