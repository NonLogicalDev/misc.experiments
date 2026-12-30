//go:build linux || darwin

package store

import (
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

func OpenChild(root, rel string) (*os.File, error) {
	if rel != "" && !ValidPath(rel) {
		return nil, os.ErrNotExist
	}
	// Pin each directory before looking up the next component. A concurrent
	// rename cannot redirect an open descriptor through a replacement symlink.
	const flags = unix.O_RDONLY | unix.O_NOFOLLOW | unix.O_NONBLOCK | unix.O_CLOEXEC | unix.O_NOCTTY
	fd, err := unix.Open(root, flags|unix.O_DIRECTORY, 0)
	if err != nil {
		return nil, err
	}
	for tail := rel; tail != ""; {
		part, rest, _ := strings.Cut(tail, "/")
		mode := flags
		if rest != "" {
			mode |= unix.O_DIRECTORY
		}
		child, err := unix.Openat(fd, part, mode, 0)
		unix.Close(fd)
		if err != nil {
			return nil, os.ErrNotExist
		}
		fd, tail = child, rest
	}
	return os.NewFile(uintptr(fd), filepath.Join(root, rel)), nil
}
