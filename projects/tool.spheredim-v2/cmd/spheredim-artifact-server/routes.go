package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"slices"
	"strings"

	"google.golang.org/protobuf/reflect/protoreflect"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
)

type implementation struct {
	Name       string   `json:"name"`
	Argv       []string `json:"argv"`
	Prefix     string   `json:"prefix,omitempty"`
	Services   []string `json:"services,omitempty"`
	Operations []string `json:"operations,omitempty"`
	handler    http.Handler
}
type routes []implementation

func (items routes) implementations() []*pb.ArtifactImplementation {
	result := make([]*pb.ArtifactImplementation, 0, len(items))
	for _, item := range items {
		result = append(result, &pb.ArtifactImplementation{
			Name: item.Name, Prefix: item.Prefix, Services: item.Services,
			Operations: item.Operations, DefaultReader: item.Operations == nil,
		})
	}
	return result
}

func validPath(s string) bool {
	return fs.ValidPath(s) && s != "." && !strings.ContainsAny(s, "\\%?#") && strings.IndexFunc(s, func(r rune) bool { return r < 32 }) < 0
}

func readConfig(filename string) (routes, error) {
	file, err := os.Open(filename)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var cfg struct {
		Implementations routes `json:"implementations"`
	}
	dec := json.NewDecoder(file)
	dec.DisallowUnknownFields()
	if err = dec.Decode(&cfg); err != nil {
		return nil, err
	}
	items := cfg.Implementations
	if len(items) == 0 || dec.Decode(new(any)) != io.EOF {
		return nil, errors.New("expected one configuration with at least one implementation")
	}
	names, owners := map[string]bool{}, map[[2]string]string{}
	for _, item := range items {
		if item.Name == "" || names[item.Name] || len(item.Argv) == 0 || item.Argv[0] == "" ||
			(item.Prefix != "" && !validPath(item.Prefix)) {
			return nil, fmt.Errorf("invalid or duplicate implementation %q", item.Name)
		}
		names[item.Name] = true
		for _, service := range item.Services {
			key := [2]string{item.Prefix, "rpc/" + service}
			if !protoreflect.FullName(service).IsValid() || owners[key] != "" {
				return nil, fmt.Errorf("invalid or duplicate service %q", service)
			}
			owners[key] = item.Name
		}
		ops := item.Operations
		if ops == nil {
			ops = []string{""}
		}
		if len(ops) == 0 && len(item.Services) == 0 {
			return nil, fmt.Errorf("empty operations for %s", item.Name)
		}
		for _, op := range ops {
			if item.Operations != nil && (!validPath(op) || strings.Contains(op, "/")) {
				return nil, fmt.Errorf("invalid operation %q", op)
			}
			key := [2]string{item.Prefix, op}
			if name := owners[key]; name != "" {
				return nil, fmt.Errorf("route conflict between %s and %s", name, item.Name)
			}
			owners[key] = item.Name
		}
	}
	// Prefer a more specific mount, then an operation over the default reader.
	slices.SortStableFunc(items, func(a, b implementation) int {
		if n := len(b.Prefix) - len(a.Prefix); n != 0 {
			return n
		}
		return len(b.Operations) - len(a.Operations)
	})
	return items, nil
}

func (items routes) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	call := r.Method == http.MethodPost
	if !call && r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Read only", http.StatusMethodNotAllowed)
		return
	}
	key := strings.TrimPrefix(r.URL.Path, "/")
	if (!call && r.ContentLength != 0) || !validPath(key) || strings.Contains(strings.ToLower(r.URL.RawPath), "%2f") {
		http.NotFound(w, r)
		return
	}
	for _, item := range items {
		rel := key
		if item.Prefix != "" {
			var ok bool
			rel, ok = strings.CutPrefix(key, item.Prefix+"/")
			if !ok {
				continue
			}
		}
		if call {
			rest, ok := strings.CutPrefix(rel, "rpc/")
			if !ok {
				continue
			}
			service, method, found := strings.Cut(rest, "/")
			if !found || !protoreflect.Name(method).IsValid() || !slices.Contains(item.Services, service) {
				continue
			}
			rel = rest
		} else if strings.HasPrefix(rel, "rpc/") {
			continue
		} else if item.Operations != nil && (!strings.Contains(rel, "/") || !slices.Contains(item.Operations, path.Base(rel))) {
			continue
		}
		if rel == "_spheredim/ready" {
			break
		}
		r.SetPathValue("resource", rel)
		item.handler.ServeHTTP(w, r)
		return
	}
	if call && !strings.HasPrefix(key, "rpc/") && !strings.Contains(key, "/rpc/") {
		http.Error(w, "Read only", 405)
		return
	}
	http.NotFound(w, r)
}
