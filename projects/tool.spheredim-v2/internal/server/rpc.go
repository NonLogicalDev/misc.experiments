package server

import (
	"context"
	"errors"
	"net/http"
	"os"

	"connectrpc.com/connect"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1"
	services "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/rpc/v1/proto_rpc_v1connect"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

type projectService struct {
	root, machine string
	projects      *[]*pb.ProjectEntry
}

func (s *projectService) mount(mux *http.ServeMux, prefix string) {
	if s.machine == "" {
		s.machine, _ = os.Hostname()
	}
	path, h := services.NewProjectServiceHandler(s, connect.WithReadMaxBytes(4096), connect.WithRequireConnectProtocolHeader())
	mux.Handle("POST "+prefix+path, http.StripPrefix(prefix, h))
}

func (s *projectService) ListProjects(context.Context, *connect.Request[pb.ListProjectsIn]) (*connect.Response[pb.ListProjectsOut], error) {
	return connect.NewResponse(&pb.ListProjectsOut{Projects: *s.projects}), nil
}

func (s *projectService) GetProject(context.Context, *connect.Request[pb.GetProjectIn]) (*connect.Response[pb.GetProjectOut], error) {
	p, err := project.Snapshot(s.root)
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, errors.New("cannot read project"))
	}
	return connect.NewResponse(&pb.GetProjectOut{Project: p}), nil
}

func (s *projectService) ListAttempts(context.Context, *connect.Request[pb.ListAttemptsIn]) (*connect.Response[pb.ListAttemptsOut], error) {
	rows, err := project.Receipts(s.root)
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, errors.New("cannot read attempts"))
	}
	return connect.NewResponse(&pb.ListAttemptsOut{Attempts: rows}), nil
}

func (s *projectService) GetLocation(_ context.Context, r *connect.Request[pb.GetLocationIn]) (*connect.Response[pb.GetLocationOut], error) {
	path, err := project.PublishedLocation(s.root, r.Msg.Id)
	var ref *project.ResourceLocation
	if errors.As(err, &ref) {
		return connect.NewResponse(&pb.GetLocationOut{Resource: ref.URI()}), nil
	}
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("artifact unavailable"))
	}
	return connect.NewResponse(&pb.GetLocationOut{Machine: s.machine, Path: path}), nil
}

func (s *projectService) GetImpact(_ context.Context, r *connect.Request[pb.GetImpactIn]) (*connect.Response[pb.GetImpactOut], error) {
	if !project.ValidID(r.Msg.Id) {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("invalid artifact ID"))
	}
	report, err := project.Cleanup(s.root, project.CleanupOptions{Action: "impact", IDs: []string{r.Msg.Id}})
	if errors.Is(err, project.ErrUnknownArtifact) {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("unknown artifact"))
	}
	if err != nil || len(report.Artifacts) != 1 {
		return nil, connect.NewError(connect.CodeInternal, errors.New("cannot check usage"))
	}
	item := report.Artifacts[0]
	return connect.NewResponse(&pb.GetImpactOut{Id: item.ID, RetentionTag: item.RetentionTag, Availability: item.Availability, Bytes: item.Bytes, Files: item.Files, Missing: item.Missing, Checkpoints: item.Checkpoints, Graphs: item.Graphs, Tabs: item.Tabs, Attempts: item.Attempts, Blockers: item.Blockers}), nil
}
