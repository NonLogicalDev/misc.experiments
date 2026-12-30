package service_test

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	pb "artifact-files/gen/spheredim/files/v1"
	services "artifact-files/gen/spheredim/files/v1/proto_files_v1connect"
	"artifact-files/internal/service"
)

func TestFileRPC(t *testing.T) {
	root := t.TempDir()
	for name, data := range map[string]string{"poses.json": `{"positions":[[0,1,2],[3,4,5]]}`, "files.json": `{"poses.json":{"file":"poses.json","artifactType":"org.example.v1/Track"},"tree":{"directory":"."},"poses.json/inspect":{"file":"poses.json"}}`} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	h, err := service.Open(filepath.Join(root, "files.json"))
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(h.Handler())
	defer server.Close()
	c := services.NewFileServiceClient(server.Client(), server.URL)
	ctx := t.Context()
	list, err := c.ListResources(ctx, connect.NewRequest(&pb.ListResourcesIn{}))
	if err != nil || len(list.Msg.Resources) != 3 {
		t.Fatal(list, err)
	}
	chunks, err := c.DescribeChunks(ctx, connect.NewRequest(&pb.DescribeChunksIn{Path: "poses.json", Chunk: proto.Int64(10)}))
	if err != nil || chunks.Msg.Chunks != 4 {
		t.Fatal(chunks, err)
	}
	_, err = c.DescribeChunks(ctx, connect.NewRequest(&pb.DescribeChunksIn{Path: "poses.json", Chunk: proto.Int64(0)}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatal(err)
	}
	dir, err := c.ListDirectory(ctx, connect.NewRequest(&pb.ListDirectoryIn{Path: "tree"}))
	if err != nil || len(dir.Msg.Children) != 2 {
		t.Fatal(dir, err)
	}
	info, err := c.Inspect(ctx, connect.NewRequest(&pb.InspectIn{Path: "poses.json"}))
	if err != nil || info.Msg.GetPositions() != 2 || info.Msg.ArtifactType != "org.example.v1/Track" {
		t.Fatal(info, err)
	}
	part, err := c.ReadPositions(ctx, connect.NewRequest(&pb.ReadPositionsIn{Path: "poses.json", Start: 1, Count: proto.Int64(1)}))
	if err != nil || len(part.Msg.Positions) != 1 || part.Msg.Positions[0].Coordinates[0] != 3 {
		t.Fatal(part, err)
	}
	stats, err := c.GetCacheInfo(ctx, connect.NewRequest(&pb.GetCacheInfoIn{}))
	if err != nil || stats.Msg.GetSourceBytes() != uint64(info.Msg.Bytes) || stats.Msg.GetHitBytes() != uint64(info.Msg.Bytes) {
		t.Fatalf("expected ReadPositions to reuse bytes from Inspect, got %v %v", stats, err)
	}
	for _, req := range []*pb.ReadPositionsIn{{Start: -1}, {Count: proto.Int64(0)}, {Count: proto.Int64(1000000000)}} {
		req.Path = "poses.json"
		if _, err := c.ReadPositions(ctx, connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Fatal(err)
		}
	}
	part, err = c.ReadPositions(ctx, connect.NewRequest(&pb.ReadPositionsIn{Path: "poses.json", Start: 1 << 62}))
	if err != nil || len(part.Msg.Positions) != 0 {
		t.Fatal(part, err)
	}
	if err := os.Truncate(filepath.Join(root, "poses.json"), 16<<20+1); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ReadPositions(ctx, connect.NewRequest(&pb.ReadPositionsIn{Path: "poses.json"})); connect.CodeOf(err) != connect.CodeResourceExhausted {
		t.Fatal(err)
	}
}
