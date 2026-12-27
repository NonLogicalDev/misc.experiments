// Package project owns portable project files, artifact lookup and attempt records.
package project

import (
	"errors"
	"fmt"
	"io"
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
	return projection.Marshal(p)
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

func Locate(root string, p *proto_project_v1.Project, id string) (string, error) {
	for _, a := range p.Artifacts {
		if a.Id != id {
			continue
		}
		var failures []error
		for _, rel := range a.Locations {
			file, err := resolve(root, rel)
			if err == nil {
				return file, nil
			}
			failures = append(failures, err)
		}
		return "", fmt.Errorf("artifact %q has no available local location %v: %v",
			id, a.Locations, errors.Join(failures...))
	}
	return "", fmt.Errorf("unknown artifact %q", id)
}

func AssetPath(root, id string) (string, error) {
	p, err := Load(root)
	if err != nil {
		return "", err
	}
	return Locate(root, p, id)
}

func copyAsset(src, dst string) (uint64, error) {
	in, err := os.Open(src)
	if err != nil {
		return 0, err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(out, in)
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	return uint64(n), err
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
		src, err := Locate(source, p, a.Id)
		if err != nil {
			return err
		}
		rel := "assets/" + a.Id
		n, err := copyAsset(src, filepath.Join(root, rel))
		if err != nil {
			return err
		}
		if a.SizeBytes != nil && *a.SizeBytes != n {
			return fmt.Errorf("unexpected size of %s", a.Id)
		}
		a.Locations = []string{rel}
		a.SizeBytes = &n
	}
	if err = createStore(root, p); err != nil {
		return err
	}
	complete = true
	return nil
}
