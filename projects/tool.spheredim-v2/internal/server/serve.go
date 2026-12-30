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
	Project string `arg:"" type:"existingdir"`
	Flags
}

type Flags struct {
	ArtifactTokenFile string   `type:"existingfile" help:"Allow local artifact servers to register with the bearer token in this file."`
	Also              []string `type:"existingdir" help:"Additional project directory in the viewer picker. Repeat to add more."`
	Machine           string   `help:"Host name for artifact locations. Defaults to the system hostname."`
	Addr              string   `help:"Listen address for the browser. Defaults to 127.0.0.1:5189 for local projects."`
	Web               string   `type:"path" help:"Viewer directory or trusted ZIP with index.html at its root."`
	Viewer            []string `sep:"none" placeholder:"NAME=PATH" help:"Mount a trusted ZIP or directory at /viewers/NAME/. Repeat for additional viewers."`
}

// Interface selects the launcher's embedded build or a trusted local override.
func (o Flags) Interface(bundled fs.FS) (http.Handler, error) {
	if o.Web == "" && bundled != nil {
		return http.FileServerFS(bundled), nil
	}
	if o.Web == "" {
		o.Web = "cmd/spheredim-viewer/dist"
	}
	return viewerFiles(o.Web)
}

func (o Options) handler(bundled fs.FS) (http.Handler, error) {
	viewer, err := o.Interface(bundled)
	if err != nil {
		return nil, err
	}
	token, err := artifactToken(o.ArtifactTokenFile)
	if err != nil {
		return nil, err
	}
	return catalog(append([]string{o.Project}, o.Also...), viewer, o.Machine, token, o.Viewer...)
}

func (o Options) Serve(bundled fs.FS) error {
	handler, err := o.handler(bundled)
	if err != nil {
		return err
	}
	if o.Addr == "" {
		o.Addr = "127.0.0.1:5189"
	}
	return Listen(o.Addr, handler)
}

func Listen(addr string, handler http.Handler) error {
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "SphereDim v2 at http://%s/\n", listener.Addr())
	srv := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	return srv.Serve(listener)
}
