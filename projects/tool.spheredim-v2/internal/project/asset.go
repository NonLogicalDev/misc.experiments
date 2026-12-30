package project

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

// File names are for browsing. Identity and deduplication use the full digest.
func assetName(digest, name string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune("/\\:*?\"<>|", r) {
			return '_'
		}
		return r
	}, name)
	// Leave room for the prefix and collision counter on 255-byte filesystems.
	if len(name) > 230 {
		ext := filepath.Ext(name)
		if len(ext) > 60 {
			ext = ""
		}
		name = name[:230-len(ext)]
		for !utf8.ValidString(name) {
			name = name[:len(name)-1]
		}
		name += ext
	}
	return "assets/" + digest[:12] + "-" + name
}

func snapshot(root, src string) (path, digest string, size uint64, err error) {
	in, err := os.Open(src)
	if err != nil {
		return "", "", 0, err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return "", "", 0, err
	}
	if !info.Mode().IsRegular() {
		return "", "", 0, fmt.Errorf("expected a regular file: %s", src)
	}
	tmp, err := os.CreateTemp(filepath.Join(root, "assets"), ".import-")
	if err != nil {
		return "", "", 0, err
	}
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, hash), in)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(tmp.Name())
		return "", "", 0, err
	}
	return tmp.Name(), fmt.Sprintf("%x", hash.Sum(nil)), uint64(n), nil
}

// Link never overwrites a file, including a file outside the manifest.
func linkSnapshot(root, tmp, digest, name string) (string, error) {
	for i := 1; ; i++ {
		candidate := name
		if i > 1 {
			candidate = fmt.Sprintf("%d-%s", i, name)
		}
		rel := assetName(digest, candidate)
		if err := os.Link(tmp, filepath.Join(root, rel)); !os.IsExist(err) {
			return rel, err
		}
	}
}

// Preserve provider aliases in order, replacing local replicas with the one
// file copied into this project. Missing local replicas don't travel with it.
func snapshotLocations(locations []string, file string) []string {
	kept := locations[:0]
	for _, location := range locations {
		if _, _, ok := ParseResource(location); ok {
			kept = append(kept, location)
		} else if file != "" {
			kept = append(kept, file)
			file = ""
		}
	}
	return kept
}

func initAsset(root, src string, a *proto_project_v1.Artifact) error {
	tmp, digest, size, err := snapshot(root, src)
	if err != nil {
		return err
	}
	defer os.Remove(tmp)
	if a.SizeBytes != nil && *a.SizeBytes != size {
		return fmt.Errorf("unexpected size of %s", a.Id)
	}
	if a.Digest != "" && a.Digest != "sha256:"+digest {
		return fmt.Errorf("unexpected digest of %s", a.Id)
	}
	rel, err := linkSnapshot(root, tmp, digest, filepath.Base(src))
	if err != nil {
		return err
	}
	a.Digest = "sha256:" + digest
	a.Locations = snapshotLocations(a.Locations, rel)
	a.SizeBytes = &size
	return nil
}

// AddAsset imports a sidecar without rewriting any existing checkpoint.
func AddAsset(root, file, mediaType string) (string, error) {
	return AddTypedAsset(root, file, MediaTypes{MediaType: mediaType})
}

// AddTypedAsset records a file's transport, content and collection types.
func AddTypedAsset(root, file string, types MediaTypes) (string, error) {
	if types.MediaType == "" {
		return "", fmt.Errorf("expected a media type")
	}
	tmp, digest, size, err := snapshot(root, file)
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp)
	id := "sha256-" + digest
	var created string
	err = updateManifest(root, func(p *proto_project_v1.Project) error {
		// Check under the writer lock so simultaneous imports converge even
		// when their original filenames differ.
		if a := artifactIndex(p)[id]; a != nil {
			if a.Digest != "sha256:"+digest || a.MediaType != types.MediaType ||
				(types.ContentType != "" && a.GetContentType() != types.ContentType) ||
				(len(types.MemberMediaTypes) > 0 && !slices.Equal(a.MemberMediaTypes, types.MemberMediaTypes)) {
				return fmt.Errorf("artifact %s already exists with different metadata", id)
			}
			// Reimporting the same verified bytes restores an evicted content ID.
			if a.Availability == proto_project_v1.Artifact_EVICTED {
				rel, err := linkSnapshot(root, tmp, digest, filepath.Base(file))
				if err != nil {
					return err
				}
				created = filepath.Join(root, rel)
				a.Locations = []string{rel}
				a.Availability = proto_project_v1.Artifact_AVAILABLE
				return nil
			}
			_, err := Locate(root, p, id)
			return err
		}
		rel, err := linkSnapshot(root, tmp, digest, filepath.Base(file))
		if err != nil {
			return err
		}
		created = filepath.Join(root, rel)
		asset := &proto_project_v1.Artifact{
			Id:               id,
			Digest:           "sha256:" + digest,
			MediaType:        types.MediaType,
			MemberMediaTypes: types.MemberMediaTypes,
			SizeBytes:        &size,
			Locations:        []string{rel},
		}
		if types.ContentType != "" {
			asset.ContentType = &types.ContentType
		}
		p.Artifacts = append(p.Artifacts, asset)
		return nil
	})
	if err != nil {
		if created != "" {
			os.Remove(created)
		}
		return "", err
	}
	return id, nil
}
