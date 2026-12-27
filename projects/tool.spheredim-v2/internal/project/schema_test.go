package project

import (
	"bytes"
	"encoding/json"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/anypb"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/viewer/v1"
)

func pack(t *testing.T, msg proto.Message) *anypb.Any {
	t.Helper()
	value, err := anypb.New(msg)
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func sampleGraph(t *testing.T) (*proto_project_v1.Project, *proto_project_v1.Graph) {
	t.Helper()
	p := &proto_project_v1.Project{
		Id:                    "sample",
		PreferredCheckpointId: "input",
		Artifacts:             []*proto_project_v1.Artifact{{Id: "points"}},
		Checkpoints: []*proto_project_v1.Checkpoint{{
			Id:      "input",
			Outputs: map[string]string{"cloud": "points"},
		}},
		Resources: []*proto_project_v1.Resource{{
			Id:       "history",
			Revision: "1",
			Content:  &proto_project_v1.Extension{Name: "graph"},
		}},
	}
	source := &proto_project_v1.Node{
		Id:           "source",
		CheckpointId: "input",
		TypedConfig:  pack(t, &proto_project_v1.CheckpointNode{}),
	}
	cloud := &proto_project_v1.Input_Upstream{
		Upstream: &proto_project_v1.OutputRef{NodeId: source.Id, Port: "cloud"},
	}
	filter := &proto_project_v1.Node{
		Id:          "filter",
		TypedConfig: pack(t, &proto_project_v1.CommandNode{}),
		Dependencies: map[string]*proto_project_v1.Input{
			"points": {Source: cloud},
		},
	}
	graph := &proto_project_v1.Graph{Nodes: []*proto_project_v1.Node{source, filter}}
	return p, graph
}

func TestValidateGraph(t *testing.T) {
	brokenView := pack(t, &proto_viewer_v1.Scene{Layers: []*proto_viewer_v1.Layer{
		{Id: "track", Sources: map[string]string{"poses": "absent"}},
	}})
	for _, tc := range []struct {
		name   string
		change func(*proto_project_v1.Project, *proto_project_v1.Graph)
	}{
		{"valid", nil},
		{"missing preferred", func(p *proto_project_v1.Project, _ *proto_project_v1.Graph) {
			p.PreferredCheckpointId = "absent"
		}},
		{"duplicate artifact", func(p *proto_project_v1.Project, _ *proto_project_v1.Graph) {
			p.Artifacts = append(p.Artifacts, p.Artifacts[0])
		}},
		{"missing layer port", func(p *proto_project_v1.Project, _ *proto_project_v1.Graph) {
			p.Checkpoints[0].Views = []*proto_project_v1.Extension{{Name: "scene", TypedConfig: brokenView}}
		}},
		{"untyped node", func(_ *proto_project_v1.Project, g *proto_project_v1.Graph) {
			g.Nodes[1].TypedConfig = nil
		}},
		{"checkpoint executor", func(_ *proto_project_v1.Project, g *proto_project_v1.Graph) {
			g.Nodes[0].Executor = &proto_project_v1.Extension{Name: "invalid"}
		}},
		{"missing input port", func(_ *proto_project_v1.Project, g *proto_project_v1.Graph) {
			g.Nodes[1].Dependencies["points"].GetUpstream().Port = "absent"
		}},
		{"missing producer", func(_ *proto_project_v1.Project, g *proto_project_v1.Graph) {
			g.Nodes[1].Dependencies["points"].GetUpstream().NodeId = "absent"
		}},
		{"broken history link", func(_ *proto_project_v1.Project, g *proto_project_v1.Graph) {
			g.Links = []*proto_project_v1.Link{{FromId: "source", ToId: "absent"}}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, graph := sampleGraph(t)
			if tc.change != nil {
				tc.change(p, graph)
			}
			p.Resources[0].Content.TypedConfig = pack(t, graph)
			err := Validate(p)
			if tc.change == nil && err != nil {
				t.Fatal(err)
			}
			if tc.change != nil && err == nil {
				t.Fatal("invalid project accepted")
			}
		})
	}
}

func TestProjectionPreservesUnknownNode(t *testing.T) {
	root := t.TempDir()
	p, graph := sampleGraph(t)
	opaque := &anypb.Any{
		TypeUrl: "type.googleapis.com/test.custom.v1.Filter",
		Value:   []byte{0x0a, 0x03, 'a', 'b', 'c'},
	}
	graph.Nodes[1].TypedConfig = opaque
	p.Resources[0].Content.TypedConfig = pack(t, graph)
	if err := Validate(p); err != nil {
		t.Fatal(err)
	}
	if err := createStore(root, p); err != nil {
		t.Fatal(err)
	}
	before := storedManifest(t, root)
	data, err := JSON(root)
	if err != nil {
		t.Fatal(err)
	}
	var view struct {
		Resources []struct {
			Content struct {
				TypedConfig struct {
					Nodes []struct {
						Id          string
						TypedConfig map[string]any
					}
				}
			}
		}
	}
	if err := json.Unmarshal(data, &view); err != nil {
		t.Fatal(err)
	}
	if len(view.Resources) != 1 {
		t.Fatalf("expected the graph resource in %s", data)
	}
	nodes := view.Resources[0].Content.TypedConfig.Nodes
	if len(nodes) != 2 || nodes[1].Id != "filter" {
		t.Fatalf("expected a source and filter node in %s", data)
	}
	config := nodes[1].TypedConfig
	if config["@type"] != opaque.TypeUrl || len(config) != 1 {
		t.Fatalf("expected a type-only projection of the unknown node: %s", data)
	}
	if !bytes.Equal(before, storedManifest(t, root)) {
		t.Fatal("projection changed the stored manifest")
	}
	if err := Publish(root, &proto_project_v1.Checkpoint{Id: "another"}, nil); err != nil {
		t.Fatal(err)
	}
	saved, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	got := new(proto_project_v1.Graph)
	if err := saved.Resources[0].Content.TypedConfig.UnmarshalTo(got); err != nil {
		t.Fatal(err)
	}
	if !proto.Equal(opaque, got.Nodes[1].TypedConfig) {
		t.Fatal("publishing another checkpoint discarded opaque configuration")
	}
}

func TestViewerNode(t *testing.T) {
	panel := func(m proto.Message) *proto_project_v1.Extension {
		return &proto_project_v1.Extension{TypedConfig: pack(t, m)}
	}
	model := func(cameraPort string) *proto_project_v1.Extension {
		return panel(&proto_viewer_v1.ModelPanel{
			Port:    "points",
			Cameras: &proto_viewer_v1.ModelPanel_CameraPort{CameraPort: cameraPort},
		})
	}
	layers := func(poses string) *proto_project_v1.Extension {
		return panel(&proto_viewer_v1.ModelPanel{
			Format: "points-ply",
			Layers: []*proto_viewer_v1.Layer{{
				Id: "scan", Representation: panel(&proto_viewer_v1.PointCloud{}),
				Sources: map[string]string{"points": "points", "poses": poses},
			}},
		})
	}
	cloud := &proto_project_v1.OutputRef{NodeId: "source", Port: "cloud"}
	viewer := &proto_project_v1.Node{
		Id:          "review",
		TypedConfig: pack(t, &proto_project_v1.ViewerNode{}),
		Dependencies: map[string]*proto_project_v1.Input{
			"points": {Source: &proto_project_v1.Input_Upstream{Upstream: cloud}},
			"poses":  {Source: &proto_project_v1.Input_ArtifactId{ArtifactId: "cameras"}},
		},
		Viewers: []*proto_project_v1.Extension{
			panel(&proto_viewer_v1.ViewerPanel{Module: "compare"}),
			panel(&proto_viewer_v1.ArtifactPanel{Port: "poses"}),
			model("poses"), layers("poses"),
			{TypedConfig: &anypb.Any{TypeUrl: "/example.custom.v1.Plugin"}},
		},
	}
	for _, tc := range []struct {
		name      string
		breakNode func(*proto_project_v1.Node)
	}{
		{"multiple panels", nil},
		{"no inputs", func(n *proto_project_v1.Node) { n.Dependencies = nil }},
		{"missing artifact", func(n *proto_project_v1.Node) {
			n.Dependencies["poses"].Source = &proto_project_v1.Input_ArtifactId{ArtifactId: "absent"}
		}},
		{"unknown producer", func(n *proto_project_v1.Node) { n.Dependencies["points"].GetUpstream().NodeId = "absent" }},
		{"no panels", func(n *proto_project_v1.Node) { n.Viewers = nil }},
		{"untyped panel", func(n *proto_project_v1.Node) { n.Viewers[0].TypedConfig = nil }},
		{"invalid module", func(n *proto_project_v1.Node) {
			n.Viewers[0] = panel(&proto_viewer_v1.ViewerPanel{Module: "../viewer"})
		}},
		{"unbound artifact port", func(n *proto_project_v1.Node) { n.Viewers[1] = panel(&proto_viewer_v1.ArtifactPanel{Port: "absent"}) }},
		{"unbound model port", func(n *proto_project_v1.Node) { delete(n.Dependencies, "points") }},
		{"unbound camera port", func(n *proto_project_v1.Node) {
			n.Viewers[2] = model("absent")
		}},
		{"unbound point layer poses", func(n *proto_project_v1.Node) { n.Viewers[2] = layers("missing") }},
		{"implicit cameras", func(n *proto_project_v1.Node) {
			n.Viewers[2] = panel(&proto_viewer_v1.ModelPanel{
				Port:    "points",
				Cameras: &proto_viewer_v1.ModelPanel_CameraArtifactId{CameraArtifactId: "cameras"},
			})
		}},
		{"checkpoint outputs", func(n *proto_project_v1.Node) { n.CheckpointId = "input" }},
		{"declared outputs", func(n *proto_project_v1.Node) { n.Outputs = map[string]*proto_project_v1.Output{"result": {}} }},
		{"executor", func(n *proto_project_v1.Node) { n.Executor = &proto_project_v1.Extension{} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, g := sampleGraph(t)
			p.Artifacts = append(p.Artifacts, &proto_project_v1.Artifact{Id: "cameras"})
			n := proto.CloneOf(viewer)
			if tc.breakNode != nil {
				tc.breakNode(n)
			}
			g.Nodes = append(g.Nodes, n)
			p.Resources[0].Content.TypedConfig = pack(t, g)
			err := Validate(p)
			if tc.breakNode == nil && err != nil {
				t.Fatal(err)
			}
			if tc.breakNode != nil && err == nil {
				t.Fatal("invalid viewer node accepted")
			}
		})
	}
}
