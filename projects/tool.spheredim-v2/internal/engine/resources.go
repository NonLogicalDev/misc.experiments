package engine

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	rpc "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	services "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1/proto_rpc_v1connect"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func validateServer(server string) error {
	u, err := url.Parse(server)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil || strings.ContainsAny(server, "?#") {
		return errors.New("--server must be an HTTP(S) API base URL without credentials, query or fragment")
	}
	return nil
}

func resourceURL(server, provider, path string) string {
	suffix := url.URL{Path: "/api/resources/" + provider + "/" + path}
	return server + suffix.EscapedPath()
}

var providerClient = &http.Client{
	Timeout:       15 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// The caller prepares the providers. Fail before starting expensive work if
// the API cannot route an output. Registration alone cannot verify its path.
func (p *Plan) checkProviders(ctx context.Context) error {
	if len(p.Job.OutputLocations) == 0 {
		return nil
	}
	if p.server == "" {
		return errors.New("external outputs require --server URL for provider verification")
	}
	registry := services.NewArtifactRegistryClient(providerClient, p.server+"/api/rpc")
	res, err := registry.List(ctx, connect.NewRequest(&rpc.ListIn{}))
	if err != nil {
		return fmt.Errorf("list artifact providers: %w", err)
	}
	for port, location := range p.Job.OutputLocations {
		provider, _, _ := project.ParseResource(location)
		if !slices.Contains(res.Msg.Names, provider) {
			return fmt.Errorf("output %s: artifact provider %q is not registered", port, provider)
		}
		// A fixed path may still hold a previous run. Never mistake those
		// bytes for a new output from a command that wrote nothing.
		if !strings.Contains(location, "{attempt}") {
			_, err := p.verifyResource(ctx, location)
			if err == nil {
				return fmt.Errorf("output %s: %s already exists, use a new location or {attempt}", port, location)
			}
			if !errors.Is(err, errMissingResource) {
				return fmt.Errorf("output %s: %w", port, err)
			}
		}
	}
	return nil
}

var errMissingResource = errors.New("resource not found")

// Probe the published resource through the same route a reader uses. Never
// download a potentially multi-gigabyte result to populate the manifest.
func (p *Plan) verifyResource(ctx context.Context, location string) (*uint64, error) {
	provider, path, ok := project.ParseResource(location)
	if !ok {
		return nil, fmt.Errorf("invalid output location %q", location)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, resourceURL(p.server, provider, path), nil)
	if err != nil {
		return nil, err
	}
	res, err := providerClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return nil, fmt.Errorf("HEAD %s: %w (404)", location, errMissingResource)
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HEAD %s: %s", location, res.Status)
	}
	if res.ContentLength < 0 {
		return nil, nil
	}
	return proto.Uint64(uint64(res.ContentLength)), nil
}
