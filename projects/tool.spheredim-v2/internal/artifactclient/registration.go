package artifactclient

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	services "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1/proto_rpc_v1connect"
)

var registrationName = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$`)
var registrationToken = regexp.MustCompile(`^[!-~]{32,512}$`)

// Build the endpoint from a literal loopback IP. Never resolve a hostname
// or let a URL path, redirect or proxy choose where the token goes.
func registrationURL(serverURL, name string) (string, error) {
	if !registrationName.MatchString(name) {
		return "", errors.New("invalid artifact server name")
	}
	bad := errors.New("registration requires a loopback HTTP origin")
	u, err := url.Parse(serverURL)
	if err != nil || u.Scheme != "http" || u.User != nil || u.Opaque != "" ||
		(u.EscapedPath() != "" && u.EscapedPath() != "/") || strings.ContainsAny(serverURL, "?#") {
		return "", bad
	}
	host := u.Hostname()
	if strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || !ip.IsLoopback() || ip.Zone() != "" || strings.HasSuffix(u.Host, ":") {
		return "", bad
	}
	port := u.Port()
	if port == "" {
		port = "80"
	}
	if p, err := strconv.ParseUint(port, 10, 16); err != nil || p == 0 {
		return "", bad
	}
	return "http://" + net.JoinHostPort(ip.String(), port) + "/api/rpc", nil
}

// ServeRegistered serves a loopback handler and renews its registration until ctx is canceled.
func ServeRegistered(ctx context.Context, handler http.Handler, serverURL, name, tokenFile string, port int) error {
	endpoint, err := registrationURL(serverURL, name)
	if err != nil {
		return err
	}
	data, err := os.ReadFile(tokenFile)
	if err != nil {
		return err
	}
	token := strings.TrimSpace(string(data))
	if !registrationToken.MatchString(token) {
		return errors.New("expected a token of 32 to 512 printable ASCII characters without spaces")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(port))
	if err != nil {
		return err
	}
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	stopped := make(chan error, 1)
	go func() { stopped <- server.Serve(listener) }()
	defer func() {
		stop, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if server.Shutdown(stop) != nil {
			server.Close()
		}
	}()

	var instance [16]byte
	rand.Read(instance[:])
	identity := &pb.RegisterIn{Name: name, Port: uint32(listener.Addr().(*net.TCPAddr).Port), Instance: fmt.Sprintf("%x", instance)}
	client := http.Client{
		Transport:     &http.Transport{},
		Timeout:       3 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	defer client.CloseIdleConnections()
	registry := services.NewArtifactRegistryClient(&client, endpoint, connect.WithReadMaxBytes(4096))
	request := func() *connect.Request[pb.RegisterIn] {
		req := connect.NewRequest(identity)
		req.Header().Set("Authorization", "Bearer "+token)
		return req
	}
	owned := false
	defer func() {
		if owned {
			req := connect.NewRequest(&pb.UnregisterIn{Name: name, Port: identity.Port, Instance: identity.Instance})
			req.Header().Set("Authorization", "Bearer "+token)
			if _, err := registry.Unregister(context.Background(), req); err != nil {
				fmt.Fprintln(os.Stderr, "Could not unregister. The lease will expire.")
			}
		}
	}()
	var delay time.Duration
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return nil
		case err := <-stopped:
			return err
		case <-time.After(delay):
		}
		// A bounded renewal must finish before withdrawing the same identity.
		res, err := registry.Register(context.WithoutCancel(ctx), request())
		if err != nil {
			switch connect.CodeOf(err) {
			case connect.CodeAlreadyExists, connect.CodeAborted:
				owned = false
				return errors.New("another artifact server owns this name, choose another --name")
			case connect.CodeUnavailable, connect.CodeDeadlineExceeded, connect.CodeResourceExhausted:
				delay = time.Second
				continue
			default:
				return fmt.Errorf("registration failed: %s", connect.CodeOf(err))
			}
		}
		if !owned {
			fmt.Println("Registered", name)
		}
		owned = true
		if res.Msg.TtlMillis == 0 {
			return errors.New("invalid registration response")
		}
		delay = time.Duration(res.Msg.TtlMillis) * time.Millisecond / 3
	}
	return nil
}
