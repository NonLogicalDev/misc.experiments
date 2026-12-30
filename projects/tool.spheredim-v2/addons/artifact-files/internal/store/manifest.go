// Package store opens declared resources without exposing unlisted files.
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

const Namespace = "io.github.nonlogicaldev.spheredim.v1/"

type Resource struct {
	File         string  `json:"file"`
	Directory    string  `json:"directory"`
	Entry        *string `json:"entry"`
	ContentType  string  `json:"contentType"`
	ArtifactType string  `json:"artifactType"`
}

type Manifest struct {
	path  string
	mu    sync.Mutex
	info  fs.FileInfo
	items map[string]Resource
}

func Open(path string) (*Manifest, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	h := &Manifest{path: abs}
	_, err = h.Snapshot()
	return h, err
}

func ValidPath(name string) bool {
	return name != "." && fs.ValidPath(name) && !strings.ContainsAny(name, "\\%?#") && strings.IndexFunc(name, func(c rune) bool { return c < 32 }) < 0
}

var dnsLabel = regexp.MustCompile(`^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$`)
var typeName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z_0-9]*$`)

func validType(value string) bool {
	ns, name, _ := strings.Cut(value, "/")
	if len(ns) > 253 || !strings.Contains(ns, ".") || !typeName.MatchString(name) {
		return false
	}
	for _, label := range strings.Split(ns, ".") {
		if !dnsLabel.MatchString(label) {
			return false
		}
	}
	return true
}

func ContentType(name string) string {
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".usda":
		return "model/vnd.usda"
	case ".usdc":
		return "model/vnd.usdc"
	case ".usd":
		return "model/vnd.usd"
	case ".usdz":
		return "model/vnd.usdz+zip"
	case ".obj":
		return "model/obj"
	}
	if kind := mime.TypeByExtension(ext); kind != "" {
		return kind
	}
	return "application/octet-stream"
}

func (m *Manifest) resolve(name string) string {
	if filepath.IsAbs(name) {
		return name
	}
	return filepath.Join(filepath.Dir(m.path), name)
}

// Replace the Manifest by rename. Each request keeps its original map while
// later requests see the new publication, even during a long transfer.
func (m *Manifest) Snapshot() (map[string]Resource, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	f, err := os.Open(m.path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if old := m.info; old != nil && os.SameFile(info, old) && info.ModTime().Equal(old.ModTime()) && info.Size() == old.Size() {
		return m.items, nil
	}
	dec := json.NewDecoder(f)
	dec.DisallowUnknownFields()
	var items map[string]Resource
	if err = dec.Decode(&items); err != nil {
		return nil, err
	}
	if items == nil || dec.Decode(new(any)) != io.EOF {
		return nil, errors.New("expected one resource map")
	}
	for key, item := range items {
		if !ValidPath(key) || (item.File == "") == (item.Directory == "") ||
			(item.Entry != nil && (item.Directory != "" || *item.Entry == "")) ||
			(item.ArtifactType != "" && !validType(item.ArtifactType)) {
			return nil, fmt.Errorf("invalid resource %q", key)
		}
		if item.Directory != "" {
			item.Directory = m.resolve(item.Directory)
			if item.ArtifactType == "" {
				item.ArtifactType = Namespace + "Directory"
			}
		} else {
			item.File = m.resolve(item.File)
			if item.ContentType == "" {
				item.ContentType = ContentType(key)
			}
			if _, _, err := mime.ParseMediaType(item.ContentType); err != nil || strings.ContainsAny(item.ContentType, "\r\n") {
				return nil, fmt.Errorf("invalid content type for %q", key)
			}
		}
		items[key] = item
	}
	m.items, m.info = items, info
	return items, nil
}
