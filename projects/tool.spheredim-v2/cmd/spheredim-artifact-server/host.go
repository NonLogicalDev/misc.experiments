package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/artifactproxy"
)

// The parent owns the socket paths. A child receives only its own listening
// descriptor, never the registration token or a TCP port to advertise.
func host(parent context.Context, config string, publish func(context.Context, http.Handler) error) error {
	routes, err := readConfig(config)
	if err != nil {
		return err
	}
	dir, err := os.MkdirTemp("", "sd-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithCancelCause(parent)
	var children sync.WaitGroup
	defer func() { cancel(nil); children.Wait() }()
	for i := range routes {
		item := &routes[i]
		socket := filepath.Join(dir, strconv.Itoa(i))
		cmd := exec.CommandContext(ctx, item.Argv[0], item.Argv[1:]...)
		cmd.Dir = filepath.Dir(config)
		cmd.Env = []string{"SPHEREDIM_LISTEN_FD=3"}
		for _, key := range []string{"HOME", "PATH", "TMPDIR", "LANG", "LC_ALL"} {
			if value, ok := os.LookupEnv(key); ok {
				cmd.Env = append(cmd.Env, key+"="+value)
			}
		}
		cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
		cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
		cmd.WaitDelay = 3 * time.Second
		if err := start(cmd, socket); err != nil {
			return fmt.Errorf("start %s: %w", item.Name, err)
		}
		children.Add(1)
		go func() {
			defer children.Done()
			err := cmd.Wait()
			if ctx.Err() == nil {
				if err == nil {
					err = fmt.Errorf("unexpected clean exit")
				}
				cancel(fmt.Errorf("%s stopped: %w", item.Name, err))
			}
		}()
		tr := &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", socket)
			},
			ResponseHeaderTimeout: 30 * time.Second,
			IdleConnTimeout:       30 * time.Second,
		}
		defer tr.CloseIdleConnections()
		if err := ready(ctx, tr); err != nil {
			if cause := context.Cause(ctx); cause != nil {
				return cause
			}
			return fmt.Errorf("%s readiness: %w", item.Name, err)
		}
		item.handler = artifactproxy.New(tr, "local")
	}
	err = publish(ctx, routes)
	if cause := context.Cause(ctx); cause != nil {
		return cause
	}
	return err
}

func start(cmd *exec.Cmd, socket string) error {
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		return err
	}
	ln.SetUnlinkOnClose(false)
	defer ln.Close()
	f, err := ln.File()
	if err != nil {
		return err
	}
	defer f.Close()
	cmd.ExtraFiles = []*os.File{f}
	return cmd.Start()
}

func ready(ctx context.Context, tr *http.Transport) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "HEAD", "http://local/_spheredim/ready", nil)
	res, err := tr.RoundTrip(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusNoContent {
		return fmt.Errorf("expected HTTP 204, received %d", res.StatusCode)
	}
	return nil
}
