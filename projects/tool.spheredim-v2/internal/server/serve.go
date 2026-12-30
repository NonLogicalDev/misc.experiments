package server

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"time"
)

// Options configure the project API.
type Options struct {
	Project string `arg:"" type:"existingdir"`
	Flags
}

type Flags struct {
	ArtifactTokenFile string   `type:"existingfile" help:"Allow local artifact servers to register with the bearer token in this file."`
	Also              []string `type:"existingdir" help:"Additional project directory to publish. Repeat to add more."`
	Machine           string   `help:"Host name for artifact locations. Defaults to the system hostname."`
	Addr              string   `help:"HTTP listen address. Defaults to 127.0.0.1:5189 for local projects."`
}

// Handler exposes the same project API in standalone and embedded mode.
func (o Options) Handler() (http.Handler, error) {
	token, err := artifactToken(o.ArtifactTokenFile)
	if err != nil {
		return nil, err
	}
	return catalog(append([]string{o.Project}, o.Also...), o.Machine, token)
}

func (o Options) Serve() error {
	handler, err := o.Handler()
	if err != nil {
		return err
	}
	if o.Addr == "" {
		o.Addr = "127.0.0.1:5189"
	}
	return Listen(o.Addr, handler, "/api/projects")
}

func Listen(addr string, handler http.Handler, path string) error {
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "SphereDim v2 at http://%s%s\n", listener.Addr(), path)
	srv := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	return srv.Serve(listener)
}
