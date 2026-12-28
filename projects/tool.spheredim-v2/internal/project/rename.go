package project

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"google.golang.org/protobuf/proto"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

type AssetRename struct {
	ID   string `json:"id"`
	From string `json:"from"`
	To   string `json:"to"`
	file os.FileInfo
}

func measureAsset(path string) (os.FileInfo, string, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, "", err
	}
	if !info.Mode().IsRegular() {
		return nil, "", fmt.Errorf("not a regular asset: %s", path)
	}
	in, err := os.Open(path)
	if err != nil {
		return nil, "", err
	}
	defer in.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, in); err != nil {
		return nil, "", err
	}
	return info, fmt.Sprintf("%x", hash.Sum(nil)), nil
}

func unchanged(path string, expected os.FileInfo) bool {
	info, err := os.Lstat(path)
	return err == nil && os.SameFile(info, expected) && info.Size() == expected.Size() && info.ModTime().Equal(expected.ModTime())
}

// RenameAssets migrates only explicitly named snapshots in assets/. Neither
// attempt output files nor graph references to stable artifact IDs are edited.
func RenameAssets(root string, names map[string]string, apply bool) ([]AssetRename, error) {
	dir, err := os.Lstat(filepath.Join(root, "assets"))
	if err != nil {
		return nil, err
	}
	if !dir.IsDir() || len(names) == 0 {
		return nil, fmt.Errorf("expected a project assets directory and nonempty name mapping")
	}
	before, err := Load(root)
	if err != nil {
		return nil, err
	}
	after := proto.CloneOf(before)
	index := artifactIndex(after)
	changes := []AssetRename{}
	taken := map[string]bool{}
	// Hash large captures before acquiring SQLite's writer lock.
	for _, id := range slices.Sorted(maps.Keys(names)) {
		name := names[id]
		if !filepath.IsLocal(name) || name == "." || strings.ContainsAny(name, "/\\:") {
			return nil, fmt.Errorf("expected a basename for %s, got %q", id, name)
		}
		a := index[id]
		if a == nil || a.Availability != proto_project_v1.Artifact_AVAILABLE || len(a.Locations) != 1 || a.Locations[0] != "assets/"+filepath.Base(a.Locations[0]) {
			return nil, fmt.Errorf("expected a single snapshot in assets/ for %q", id)
		}
		old := a.Locations[0]
		info, digest, err := measureAsset(filepath.Join(root, old))
		if err != nil {
			return nil, err
		}
		if (a.SizeBytes != nil && *a.SizeBytes != uint64(info.Size())) || (a.Digest != "" && a.Digest != "sha256:"+digest) {
			return nil, fmt.Errorf("stored size or digest differs for %s", id)
		}
		dest := assetName(digest, name)
		if old == dest {
			continue
		}
		if _, err := os.Lstat(filepath.Join(root, dest)); !os.IsNotExist(err) || taken[dest] {
			return nil, fmt.Errorf("asset destination unavailable: %s", dest)
		}
		taken[dest] = true
		a.Locations[0] = dest
		a.Digest = "sha256:" + digest
		changes = append(changes, AssetRename{ID: id, From: old, To: dest, file: info})
	}
	// Keep opaque extensions intact. A plugin or another artifact may still
	// refer directly to an old path rather than through its stable ID.
	data, err := binaryProto.Marshal(after)
	if err != nil {
		return nil, err
	}
	for _, c := range changes {
		if bytes.Contains(data, []byte(c.From)) {
			return nil, fmt.Errorf("another manifest entry references %s", c.From)
		}
	}
	if !apply || len(changes) == 0 {
		return changes, nil
	}

	linked := 0
	err = updateManifest(root, func(p *proto_project_v1.Project) error {
		if !proto.Equal(p, before) {
			return fmt.Errorf("project changed during migration, retry")
		}
		for _, c := range changes {
			src, dst := filepath.Join(root, c.From), filepath.Join(root, c.To)
			if !unchanged(src, c.file) {
				return fmt.Errorf("asset changed: %s", src)
			}
			if err := os.Link(src, dst); err != nil {
				return err
			}
			linked++
		}
		p.Artifacts = after.Artifacts
		return nil
	})
	// A rollback leaves the original names live. A commit makes the new
	// names live. In both cases verify the surviving link before unlinking.
	var cleanup error
	for _, c := range changes[:linked] {
		drop, keep := filepath.Join(root, c.From), filepath.Join(root, c.To)
		if err != nil {
			drop, keep = keep, drop
		}
		if !unchanged(drop, c.file) || !unchanged(keep, c.file) {
			cleanup = errors.Join(cleanup, fmt.Errorf("retained changed link %s", drop))
			continue
		}
		cleanup = errors.Join(cleanup, os.Remove(drop))
	}
	return changes, errors.Join(err, cleanup)
}
