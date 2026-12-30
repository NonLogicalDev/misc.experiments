// Command spheredim-viewer serves the read-only project viewer.
package main

import (
	"fmt"
	"io/fs"
	"net/http"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
	"github.com/alecthomas/kong"
)

// A source checkout can run against the Vite output without rebuilding Go.
var bundled fs.FS

type command struct {
	Project string   `arg:"" optional:"" type:"existingdir" help:"Local project directory. Omit when connecting to a server."`
	Server  string   `placeholder:"URL" help:"Show all projects published by a running SphereDim server. Listens on 127.0.0.1:5190 by default."`
	Web     string   `type:"path" help:"Viewer directory or trusted ZIP with index.html at its root."`
	Viewer  []string `sep:"none" placeholder:"NAME=PATH" help:"Mount a local ZIP or directory at /viewers/NAME/. Repeat for additional viewers."`
	server.Flags
}

func (c command) interfaceFiles(files fs.FS) (http.Handler, error) {
	if c.Web != "" {
		return viewerFiles(c.Web)
	}
	if files != nil {
		return http.FileServerFS(files), nil
	}
	return viewerFiles("cmd/spheredim-viewer/dist")
}

func (c command) handler(files fs.FS) (http.Handler, error) {
	if c.Server == "" && c.Project == "" {
		return nil, fmt.Errorf("specify a project directory or --server URL")
	}
	if c.Server != "" && (c.Project != "" || len(c.Also) > 0 || c.Machine != "" || c.ArtifactTokenFile != "") {
		return nil, fmt.Errorf("--server uses the server's projects and machine. Omit PROJECT, --also, --machine and --artifact-token-file")
	}
	viewer, err := c.interfaceFiles(files)
	if err != nil {
		return nil, err
	}
	if c.Server != "" {
		return remoteViewer(c.Server, viewer, c.Viewer...)
	}
	api, err := (server.Options{Project: c.Project, Flags: c.Flags}).Handler()
	if err != nil {
		return nil, err
	}
	return viewerHandler(api, viewer, c.Viewer...)
}

func (c command) run() error {
	handler, err := c.handler(bundled)
	if err != nil {
		return err
	}
	if c.Addr == "" {
		c.Addr = "127.0.0.1:5189"
		if c.Server != "" {
			c.Addr = "127.0.0.1:5190"
		}
	}
	return server.Listen(c.Addr, handler, "/")
}

func main() {
	var options command
	ctx := kong.Parse(&options, kong.Name("spheredim-viewer"),
		kong.Description("Serve SphereDim projects and the browser viewer read-only."))
	ctx.FatalIfErrorf(options.run())
}
