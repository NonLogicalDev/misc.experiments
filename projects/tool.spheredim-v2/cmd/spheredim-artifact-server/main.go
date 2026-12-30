// Command spheredim-artifact-server hosts local artifact implementations.
package main

import (
	"context"
	"errors"
	"os"
	"os/signal"
	"syscall"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/artifactclient"
	"github.com/alecthomas/kong"
)

type options struct {
	Config      string `arg:"" type:"existingfile" help:"Trusted JSON file listing the implementations to start."`
	ID          string `name:"id" aliases:"name" default:"survey" help:"Public identifier for this machine's resources across all projects."`
	Description string `help:"Public description of the resources this server provides."`
	Force       bool   `help:"Replace an existing registration for this ID on startup."`
	Server      string `default:"http://127.0.0.1:5189" help:"SphereDim project API URL."`
	Listen      string `placeholder:"IP" help:"Local IP for registration and resource reads on a trusted network. Defaults to loopback."`
	Port        int    `help:"Port for the project API to connect to. Defaults to an available port."`
}

func (o options) run(ctx context.Context) error {
	return host(ctx, o.Config, func(ctx context.Context, h routes) error {
		return artifactclient.ServeRegistered(ctx, h, o.Server, o.Listen, o.Port, artifactclient.Registration{
			ID: o.ID, Description: o.Description, Force: o.Force, Implementations: h.implementations(),
		})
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
