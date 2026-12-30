// Command spheredim-artifact-server hosts local artifact implementations.
package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"os/signal"
	"syscall"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/artifactclient"
	"github.com/alecthomas/kong"
)

type options struct {
	Config    string `arg:"" type:"existingfile" help:"Trusted JSON file listing the implementations to start."`
	Name      string `default:"survey" help:"Public name for this machine's resources across all projects."`
	Server    string `default:"http://127.0.0.1:5189" help:"Loopback SphereDim API URL."`
	TokenFile string `required:"" type:"existingfile" help:"Registration token shared with spheredim serve."`
	Port      int    `help:"Loopback port for the project API to connect to. Defaults to an available port."`
}

func (o options) run(ctx context.Context) error {
	return host(ctx, o.Config, func(ctx context.Context, h http.Handler) error {
		return artifactclient.ServeRegistered(ctx, h, o.Server, o.Name, o.TokenFile, o.Port)
	})
}

func main() {
	var opts options
	cli := kong.Parse(&opts, kong.Name("spheredim-artifact-server"), kong.Description("Start local artifact implementations and publish them as one server."))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := opts.run(ctx); err != nil && !errors.Is(err, context.Canceled) {
		cli.FatalIfErrorf(err)
	}
}
