//go:build !linux && !darwin

package service

import (
	"net/http"

	pb "artifact-files/gen/spheredim/files/v1"
)

// Refuse traversal on platforms without the descriptor-based implementation.
func (m *Service) serveDirectory(w http.ResponseWriter, r *http.Request, root, rel, kind string) {
	http.Error(w, "Directory resources require Linux or macOS", http.StatusNotImplemented)
}

func listDirectory(root, rel string) (*pb.ListDirectoryOut, error) { return nil, http.ErrNotSupported }
