package server_test

import (
	"net/http/httptest"
	"path/filepath"
	"testing"

	"connectrpc.com/connect"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	services "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1/proto_rpc_v1connect"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	server "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/server"
)

func TestProjectRPC(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	h, err := (server.Options{Project: root, Flags: server.Flags{Machine: "machine"}}).Handler()
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	ctx := t.Context()
	for _, prefix := range []string{"", "/projects/walk"} {
		client := services.NewProjectServiceClient(srv.Client(), srv.URL+prefix+"/api/rpc")
		list, err := client.ListProjects(ctx, connect.NewRequest(&pb.ListProjectsIn{}))
		if err != nil || len(list.Msg.Projects) != 1 || list.Msg.Projects[0].Id != "walk" {
			t.Fatal(list, err)
		}
		p, err := client.GetProject(ctx, connect.NewRequest(&pb.GetProjectIn{}))
		if err != nil || p.Msg.Project.Id != "walk" {
			t.Fatal(p, err)
		}
		if _, err := client.ListAttempts(ctx, connect.NewRequest(&pb.ListAttemptsIn{})); err != nil {
			t.Fatal(err)
		}
		loc, err := client.GetLocation(ctx, connect.NewRequest(&pb.GetLocationIn{Id: "points"}))
		if err != nil || loc.Msg.Machine != "machine" || loc.Msg.Path == "" {
			t.Fatal(loc, err)
		}
		impact, err := client.GetImpact(ctx, connect.NewRequest(&pb.GetImpactIn{Id: "points"}))
		if err != nil || impact.Msg.Id != "points" || impact.Msg.Bytes == 0 {
			t.Fatal(impact, err)
		}
	}
}
