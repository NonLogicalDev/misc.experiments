package worker

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Resource names a worker-local source and/or an explicitly trusted HTTP
// endpoint. Direct passes the source to a trusted tool without copy isolation.
type Resource struct {
	Path   string `json:"path,omitempty"`
	URL    string `json:"url,omitempty"`
	Direct bool   `json:"direct,omitempty"`
}

func resourceName(arg string) (string, bool) {
	s, ok := strings.CutPrefix(arg, "{resource:")
	if !ok {
		return "", false
	}
	return strings.CutSuffix(s, "}")
}

func (j Job) validateResources() error {
	used := make(map[string]bool)
	for i, arg := range j.Argv {
		if !strings.Contains(arg, "{resource:") {
			continue
		}
		name, ok := resourceName(arg)
		_, input := j.Inputs[name]
		_, resource := j.Resources[name]
		if i == 0 || !ok || (!input && !resource) {
			return fmt.Errorf("argument %d: expected a whole {resource:name} argument for a declared input", i)
		}
		used[name] = true
	}
	for name, r := range j.Resources {
		if r.Path == "" && r.URL == "" {
			return fmt.Errorf("resource %q: expected a local path or URL", name)
		}
		if r.Direct && !used[name] {
			return fmt.Errorf("direct resource %q requires a {resource:%s} argument", name, name)
		}
		if r.URL != "" {
			u, err := url.Parse(r.URL)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") ||
				u.Hostname() == "" || u.User != nil || u.Fragment != "" {
				return fmt.Errorf("resource %q: expected an HTTP or HTTPS URL without credentials or fragment", name)
			}
		}
	}
	return nil
}

func (j Job) prepareInputs(ctx context.Context, inputs string) ([]string, error) {
	sources := make(map[string]Resource, len(j.Inputs)+len(j.Resources))
	for name, path := range j.Inputs {
		sources[name] = Resource{Path: path}
	}
	for name, r := range j.Resources {
		sources[name] = r
	}
	values := make(map[string]string, len(sources))
	for name, r := range sources {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		value, err := r.prepare(ctx, filepath.Join(inputs, name))
		if err != nil {
			return nil, fmt.Errorf("prepare input %q: %w", name, err)
		}
		if !r.Direct {
			value = filepath.Join("inputs", name)
		}
		values[name] = value
	}
	argv := slices.Clone(j.Argv)
	for i, arg := range argv {
		if name, ok := resourceName(arg); ok {
			argv[i] = values[name]
		}
	}
	return argv, nil
}

func (r Resource) prepare(ctx context.Context, dst string) (string, error) {
	if r.Path != "" {
		info, err := os.Lstat(r.Path)
		if err == nil {
			if !info.Mode().IsRegular() && !(r.Direct && info.IsDir()) {
				return "", fmt.Errorf("unsupported input type: %q", r.Path)
			}
			var file *os.File
			file, err = os.Open(r.Path)
			if err == nil {
				defer file.Close()
				if r.Direct {
					return filepath.Abs(r.Path)
				}
				return "", stage(file, dst, 0400|info.Mode().Perm()&0100)
			}
		}
		// Fall back only when opening the source failed. Never retry a failed
		// copy against a different source after bytes have been written.
		if r.URL == "" {
			return "", err
		}
	}
	if r.Direct {
		return r.URL, nil
	}
	return "", download(ctx, r.URL, dst)
}

func download(ctx context.Context, address, dst string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept-Encoding", "identity")
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("artifact server returned HTTP %d", res.StatusCode)
	}
	return stage(res.Body, dst, 0400)
}
