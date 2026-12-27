package project

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

// AddAsset imports a sidecar without rewriting any existing checkpoint.
func AddAsset(root, file, mediaType string) (string, error) {
	return AddTypedAsset(root, file, MediaTypes{MediaType: mediaType})
}

// AddTypedAsset records a file's transport, content and collection types.
func AddTypedAsset(root, file string, types MediaTypes) (string, error) {
	in, err := os.Open(file)
	if err != nil {
		return "", err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || types.MediaType == "" {
		return "", fmt.Errorf("expected a regular file and media type")
	}
	tmp, err := os.CreateTemp(filepath.Join(root, "assets"), "import-")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, hash), in)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", err
	}
	digest := fmt.Sprintf("%x", hash.Sum(nil))
	id := "sha256-" + digest
	rel := "assets/" + id
	dest := filepath.Join(root, rel)
	if err := os.Link(tmp.Name(), dest); err != nil {
		if os.IsExist(err) {
			p, loadErr := Load(root)
			if loadErr != nil {
				return "", loadErr
			}
			for _, a := range p.Artifacts {
				if a.Id != id || a.Digest != "sha256:"+digest {
					continue
				}
				if a.MediaType != types.MediaType ||
					(types.ContentType != "" && a.GetContentType() != types.ContentType) ||
					(len(types.MemberMediaTypes) > 0 && !slices.Equal(a.MemberMediaTypes, types.MemberMediaTypes)) {
					return "", fmt.Errorf("artifact %s already exists with different type metadata", id)
				}
				return id, nil
			}
		}
		return "", err
	}
	size := uint64(n)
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
	err = updateManifest(root, func(p *proto_project_v1.Project) {
		p.Artifacts = append(p.Artifacts, asset)
	})
	if err != nil {
		os.Remove(dest)
		return "", err
	}
	return id, nil
}
