// Command spheredim-viewer serves the read-only project viewer.
package main

import (
	"fmt"
	"io/fs"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
	"github.com/alecthomas/kong"
)

// A source checkout can run against the Vite output without rebuilding Go.
var bundled fs.FS

type command struct {
	Project string `arg:"" optional:"" type:"existingdir" help:"Local project directory. Omit when connecting to a server."`
	Server  string `placeholder:"URL" help:"Show all projects published by a running SphereDim server. Listens on 127.0.0.1:5190 by default."`
	server.Flags
}

func (c command) run() error {
	if c.Server == "" {
		if c.Project == "" {
			return fmt.Errorf("specify a project directory or --server URL")
		}
		return (server.Options{Project: c.Project, Flags: c.Flags}).Serve(bundled)
	}
	if c.Project != "" || len(c.Also) > 0 || c.Machine != "" || len(c.Viewer) > 0 || c.ArtifactTokenFile != "" {
		return fmt.Errorf("--server uses the server's projects, machine and named viewers. Omit PROJECT, --also, --machine, --artifact-token-file and --viewer")
	}
	viewer, err := c.Interface(bundled)
	if err != nil {
		return err
	}
	handler, err := remoteViewer(c.Server, viewer)
	if err != nil {
		return err
	}
	if c.Addr == "" {
		c.Addr = "127.0.0.1:5190"
	}
	return server.Listen(c.Addr, handler)
}

func main() {
	var options command
	ctx := kong.Parse(&options, kong.Name("spheredim-viewer"),
		kong.Description("Serve SphereDim projects and the browser viewer read-only."))
	ctx.FatalIfErrorf(options.run())
}
