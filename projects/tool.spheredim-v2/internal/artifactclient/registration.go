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
	"google.golang.org/protobuf/proto"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	services "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1/proto_rpc_v1connect"
)

var registrationName = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$`)

type Registration struct {
	ID, Description string
	Force           bool
	Implementations []*pb.ArtifactImplementation
}

// A loopback listener can only accept callbacks from a local project API.
func registrationURL(serverURL, name string, localOnly bool) (*url.URL, error) {
	if !registrationName.MatchString(name) {
		return nil, errors.New("invalid artifact server ID")
	}
	bad := errors.New("expected an HTTP origin for --server")
	u, err := url.Parse(serverURL)
	if err != nil || u.Scheme != "http" || u.User != nil || u.Opaque != "" ||
		(u.EscapedPath() != "" && u.EscapedPath() != "/") || strings.ContainsAny(serverURL, "?#") {
		return nil, bad
	}
	host := u.Hostname()
	if strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	}
	if host == "" || strings.HasSuffix(u.Host, ":") {
		return nil, bad
	}
	if localOnly {
		ip, err := netip.ParseAddr(host)
		if err != nil || !ip.IsLoopback() || ip.Zone() != "" {
			return nil, errors.New("set --listen to a local IP to register with a remote project API")
		}
	}
	port := u.Port()
	if port == "" {
		port = "80"
	}
	if p, err := strconv.ParseUint(port, 10, 16); err != nil || p == 0 {
		return nil, bad
	}
	return &url.URL{Scheme: "http", Host: net.JoinHostPort(host, port), Path: "/api/rpc"}, nil
}

// ServeRegistered uses the same local IP for registration and resource reads.
// An empty listenIP selects loopback. The lease lasts until ctx is canceled.
func ServeRegistered(ctx context.Context, handler http.Handler, serverURL, listenIP string, port int, reg Registration) error {
	endpoint, err := registrationURL(serverURL, reg.ID, listenIP == "")
	if err != nil {
		return err
	}
	if listenIP == "" {
		listenIP = "127.0.0.1"
		if strings.Contains(endpoint.Hostname(), ":") {
			listenIP = "::1"
		}
	}
	ip, err := netip.ParseAddr(listenIP)
	if err != nil || ip.Zone() != "" || !(ip.IsLoopback() || ip.IsGlobalUnicast()) {
		return errors.New("--listen requires a local unicast IP address")
	}
	dialer := net.Dialer{LocalAddr: &net.TCPAddr{IP: ip.AsSlice()}}
	listener, err := net.Listen("tcp", net.JoinHostPort(listenIP, strconv.Itoa(port)))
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
	identity := &pb.RegisterIn{
		Name: reg.ID, Port: uint32(listener.Addr().(*net.TCPAddr).Port),
		Instance: fmt.Sprintf("%x", instance), Force: reg.Force,
		Description: reg.Description, Implementations: reg.Implementations,
	}
	// An oversized registration would otherwise retry every HTTP 429 forever.
	if proto.Size(identity) > 64<<10 {
		return errors.New("artifact server registration exceeds 64 KiB")
	}
	client := http.Client{
		Transport:     &http.Transport{DialContext: dialer.DialContext},
		Timeout:       3 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	defer client.CloseIdleConnections()
	registry := services.NewArtifactRegistryClient(&client, endpoint.String(), connect.WithReadMaxBytes(4096))
	owned := false
	defer func() {
		if owned {
			req := connect.NewRequest(&pb.UnregisterIn{Name: reg.ID, Port: identity.Port, Instance: identity.Instance})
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
		res, err := registry.Register(context.WithoutCancel(ctx), connect.NewRequest(identity))
		if err != nil {
			switch connect.CodeOf(err) {
			case connect.CodeAlreadyExists, connect.CodeAborted:
				owned = false
				return errors.New("another artifact server owns this ID, choose another --id")
			case connect.CodeUnavailable, connect.CodeDeadlineExceeded, connect.CodeResourceExhausted:
				delay = time.Second
				continue
			default:
				return fmt.Errorf("registration failed: %s", connect.CodeOf(err))
			}
		}
		if !owned {
			// Once displaced, this process must never take the ID back on renewal.
			identity.Force = false
			fmt.Println("Registered", reg.ID)
		}
		owned = true
		if res.Msg.TtlMillis == 0 {
			return errors.New("invalid registration response")
		}
		delay = time.Duration(res.Msg.TtlMillis) * time.Millisecond / 3
	}
	return nil
}
