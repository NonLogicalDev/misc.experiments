// Package project owns portable project files, artifact lookup and attempt records.
package project

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"google.golang.org/protobuf/encoding/protojson"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

var idPattern = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$`)

func ValidID(id string) bool { return idPattern.MatchString(id) }

func JSON(root string) ([]byte, error) {
	p, err := Snapshot(root)
	if err != nil {
		return nil, err
	}
	return projection.Marshal(p)
}

// Snapshot resolves inherited graph media types for both API representations.
func Snapshot(root string) (*proto_project_v1.Project, error) {
	p, err := Load(root)
	if err != nil {
		return nil, err
	}
	for _, r := range p.Resources {
		config := r.GetContent().GetTypedConfig()
		g := new(proto_project_v1.Graph)
		if !config.MessageIs(g) {
			continue
		}
		if err := config.UnmarshalTo(g); err != nil {
			return nil, err
		}
		InheritMediaTypes(p, g)
		config.Value, err = binaryProto.Marshal(g)
		if err != nil {
			return nil, err
		}
	}
	return p, nil
}

// Local artifact locations always resolve inside the project directory.
func resolve(root, rel string) (string, error) {
	if !fs.ValidPath(rel) || strings.ContainsAny(rel, ":\\") {
		return "", fmt.Errorf("invalid local path %q", rel)
	}
	base, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	base, err = filepath.EvalSymlinks(base)
	if err != nil {
		return "", err
	}
	file, err := filepath.EvalSymlinks(filepath.Join(base, rel))
	if err != nil {
		return "", err
	}
	sub, err := filepath.Rel(base, file)
	if err != nil || !filepath.IsLocal(sub) {
		return "", errors.New("path escapes project")
	}
	info, err := os.Stat(file)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("not a regular file")
	}
	return file, nil
}

var ErrUnavailable = errors.New("artifact unavailable")

func available(a *proto_project_v1.Artifact) error {
	if a.Availability != proto_project_v1.Artifact_AVAILABLE {
		return fmt.Errorf("%w: %s is %s", ErrUnavailable, a.Id, strings.ToLower(a.Availability.String()))
	}
	return nil
}

// AvailableArtifact checks the record even when a worker supplies its bytes.
func AvailableArtifact(p *proto_project_v1.Project, id string) (*proto_project_v1.Artifact, error) {
	for _, a := range p.Artifacts {
		if a.Id == id {
			if err := available(a); err != nil {
				return nil, err
			}
			return a, nil
		}
	}
	return nil, fmt.Errorf("unknown artifact %q", id)
}

// ParseResource accepts a provider and a relative path, never a network address.
// Keep this syntax aligned with the viewer's resourceParts.
func ParseResource(location string) (provider, path string, valid bool) {
	key, ok := strings.CutPrefix(location, "resource:")
	provider, path, slash := strings.Cut(key, "/")
	if !ok || !slash || !ValidID(provider) || path == "." || !fs.ValidPath(path) || strings.ContainsAny(path, "\\%?#") {
		return "", "", false
	}
	return provider, path, strings.IndexFunc(path, func(r rune) bool { return r < 0x20 }) < 0
}

// ResourceLocation identifies the provider and path declared for an artifact.
type ResourceLocation struct {
	ID, Provider, Path string
}

func (r *ResourceLocation) Error() string {
	return fmt.Sprintf("artifact %q at %s requires --server URL or --resources FILE", r.ID, r.URI())
}

func (r *ResourceLocation) URI() string {
	return "resource:" + r.Provider + "/" + r.Path
}

// Locate prefers the first available local file, then the first resource URI.
func Locate(root string, p *proto_project_v1.Project, id string) (string, error) {
	a, err := AvailableArtifact(p, id)
	if err != nil {
		return "", err
	}
	return resolveLocation(root, a, false)
}

func resolveLocation(root string, a *proto_project_v1.Artifact, published bool) (string, error) {
	var resource *ResourceLocation
	for _, location := range a.Locations {
		if provider, path, ok := ParseResource(location); ok {
			resource = &ResourceLocation{a.Id, provider, path}
			if published {
				return "", resource
			}
			break
		}
	}
	var failures []error
	for _, rel := range a.Locations {
		if _, _, ok := ParseResource(rel); ok {
			continue
		}
		file, err := resolve(root, rel)
		if err == nil {
			return file, nil
		}
		failures = append(failures, err)
	}
	if resource != nil {
		return "", resource
	}
	return "", fmt.Errorf("artifact %q has no available local location %v: %v",
		a.Id, a.Locations, errors.Join(failures...))
}

func AssetPath(root, id string) (string, error) {
	p, err := Load(root)
	if err != nil {
		return "", err
	}
	return Locate(root, p, id)
}

// PublishedLocation prefers a *ResourceLocation error over a local replica.
// Without a resource URI it returns the same file as AssetPath.
func PublishedLocation(root, id string) (string, error) {
	p, err := Load(root)
	if err != nil {
		return "", err
	}
	a, err := AvailableArtifact(p, id)
	if err != nil {
		return "", err
	}
	return resolveLocation(root, a, true)
}

// Init snapshots only declared inputs, never the rest of the source folder.
func Init(source, root string) error {
	data, err := os.ReadFile(filepath.Join(source, "project.proto.json"))
	if err != nil {
		return err
	}
	p := new(proto_project_v1.Project)
	if err = protojson.Unmarshal(data, p); err != nil {
		return fmt.Errorf("parse project.proto.json: %w", err)
	}
	if err = Validate(p); err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(root), 0700); err != nil {
		return err
	}
	if err = os.Mkdir(root, 0700); err != nil {
		return err
	}
	complete := false
	defer func() {
		if !complete {
			os.RemoveAll(root)
		}
	}()
	if err = os.Mkdir(filepath.Join(root, "assets"), 0700); err != nil {
		return err
	}
	for _, a := range p.Artifacts {
		if a.Availability != proto_project_v1.Artifact_AVAILABLE {
			// A portable copy carries history, never paths to files we didn't copy.
			a.Availability = proto_project_v1.Artifact_EVICTED
			a.Locations = nil
			continue
		}
		src, err := resolveLocation(source, a, false)
		var resource *ResourceLocation
		if errors.As(err, &resource) {
			a.Locations = snapshotLocations(a.Locations, "")
			continue
		}
		if err != nil {
			return err
		}
		if err := initAsset(root, src, a); err != nil {
			return err
		}
	}
	if err = createStore(root, p); err != nil {
		return err
	}
	complete = true
	return nil
}
