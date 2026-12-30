// Command artifact-files serves a manifest on a Unix listener inherited from SphereDim.
package main

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/alecthomas/kong"

	"artifact-files/internal/service"
)

type byteSize uint64

func (c *byteSize) UnmarshalText(input []byte) error {
	value := string(input)
	suffix := strings.TrimLeft(value, "0123456789")
	unit, ok := map[string]uint64{
		"": 1, "B": 1,
		"KB": 1e3, "MB": 1e6, "GB": 1e9, "TB": 1e12,
		"KIB": 1 << 10, "MIB": 1 << 20, "GIB": 1 << 30, "TIB": 1 << 40,
	}[strings.ToUpper(suffix)]
	n, err := strconv.ParseUint(strings.TrimSuffix(value, suffix), 10, 64)
	if !ok || err != nil || n > math.MaxUint64/unit {
		return fmt.Errorf("invalid size %q: use a nonnegative byte count or a size such as 3GB or 128MiB", value)
	}
	*c = byteSize(n * unit)
	return nil
}

func main() {
	var opts struct {
		CacheSize     *byteSize     `placeholder:"SIZE" help:"Shared LRU budget for file blocks and decompressed ZIP members, e.g. 3GB, 128MiB or bytes (default 128MiB, 0 disables)."`
		MetadataTTL   time.Duration `name:"metadata-ttl" placeholder:"DURATION" help:"Reuse registered file descriptors and metadata for a fixed interval, e.g. 60s (default off, requires caching)."`
		MaxMemberSize *byteSize     `placeholder:"SIZE" help:"Limit both compressed and expanded sizes of each DEFLATE member (default 96MiB, 0 disables DEFLATE)."`
		Manifest      string        `arg:"" type:"existingfile" help:"JSON map of public resource names to files, directories or archive entries."`
	}
	cli := kong.Parse(&opts, kong.Name("artifact-files"), kong.Description("Serve read-only artifacts on the Unix socket passed by SphereDim."))
	limits := service.DefaultLimits()
	limits.MetadataTTL = opts.MetadataTTL
	if opts.CacheSize != nil {
		limits.CacheBytes = uint64(*opts.CacheSize)
	}
	if opts.MaxMemberSize != nil {
		limits.MaxMemberBytes = uint64(*opts.MaxMemberSize)
	}
	h, err := service.OpenWithLimits(opts.Manifest, limits)
	cli.FatalIfErrorf(err)
	listener, err := inheritedListener()
	cli.FatalIfErrorf(err)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	cli.FatalIfErrorf(serve(ctx, listener, h.Handler()))
}

func inheritedListener() (net.Listener, error) {
	fd, err := strconv.Atoi(os.Getenv("SPHEREDIM_LISTEN_FD"))
	if err != nil || fd < 3 {
		return nil, errors.New("SPHEREDIM_LISTEN_FD must specify an inherited Unix listener")
	}
	file := os.NewFile(uintptr(fd), "SPHEREDIM_LISTEN_FD")
	if file == nil {
		return nil, errors.New("invalid SPHEREDIM_LISTEN_FD")
	}
	defer file.Close() // FileListener duplicates the descriptor.
	listener, err := net.FileListener(file)
	if err != nil {
		return nil, err
	}
	if listener.Addr().Network() != "unix" {
		listener.Close()
		return nil, errors.New("SPHEREDIM_LISTEN_FD must be a Unix stream socket")
	}
	return listener, nil
}

func serve(ctx context.Context, listener net.Listener, handler http.Handler) error {
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	stopped := make(chan error, 1)
	go func() { stopped <- server.Serve(listener) }()
	select {
	case err := <-stopped:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			server.Close()
			return err
		}
		return nil
	}
}
