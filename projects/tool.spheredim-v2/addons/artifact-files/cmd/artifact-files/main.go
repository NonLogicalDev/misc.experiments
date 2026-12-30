// Command artifact-files serves a manifest on a Unix listener inherited from SphereDim.
package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/alecthomas/kong"

	"artifact-files/internal/service"
)

func main() {
	var opts struct {
		Manifest string `arg:"" type:"existingfile" help:"JSON map of public resource names to files, directories or archive entries."`
	}
	cli := kong.Parse(&opts, kong.Name("artifact-files"), kong.Description("Serve read-only artifacts on the Unix socket passed by SphereDim."))
	h, err := service.Open(opts.Manifest)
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
