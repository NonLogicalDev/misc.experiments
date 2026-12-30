package server

import (
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"time"
)

// Options are shared by the standalone viewer and spheredim serve.
type Options struct {
	Project string   `arg:"" type:"existingdir"`
	Also    []string `type:"existingdir" help:"Additional project directory in the viewer picker. Repeat to add more."`
	Machine string   `help:"Host name for artifact locations. Defaults to the system hostname."`
	Addr    string   `default:"127.0.0.1:5189"`
	Web     string   `type:"path" help:"Viewer directory or trusted ZIP with index.html at its root."`
	Viewer  []string `sep:"none" placeholder:"NAME=PATH" help:"Mount a trusted ZIP or directory at /viewers/NAME/. Repeat for additional viewers."`
}

func (o Options) handler(bundled fs.FS) (http.Handler, error) {
	var viewer http.Handler
	if o.Web == "" && bundled != nil {
		viewer = http.FileServerFS(bundled)
	} else {
		if o.Web == "" {
			o.Web = "cmd/spheredim-viewer/dist"
		}
		files, err := viewerFiles(o.Web)
		if err != nil {
			return nil, err
		}
		viewer = files
	}
	return Catalog(append([]string{o.Project}, o.Also...), viewer, o.Machine, o.Viewer...)
}

func (o Options) Serve(bundled fs.FS) error {
	handler, err := o.handler(bundled)
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp", o.Addr)
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "SphereDim v2 at http://%s/\n", listener.Addr())
	srv := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	return srv.Serve(listener)
}
