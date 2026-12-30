package project

import (
	"fmt"
	"strings"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/dynamicpb"

	_ "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/example/lens/v1"
	_ "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/example/metrics/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/viewer/v1"
)

// Preserve unknown Any bytes in the SQLite manifest. Only the inspector projection
// substitutes a type-only message when the matching plugin isn't installed.
type reader struct{ *protoregistry.Types }

func (r reader) FindMessageByURL(url string) (protoreflect.MessageType, error) {
	t, err := r.Types.FindMessageByURL(url)
	if err != protoregistry.NotFound {
		return t, err
	}
	name := protoreflect.FullName(url[strings.LastIndexByte(url, '/')+1:])
	if !name.IsValid() {
		return nil, err
	}
	file, err := protodesc.NewFile(&descriptorpb.FileDescriptorProto{
		Name:    proto.String("opaque.proto"),
		Syntax:  proto.String("proto3"),
		Package: proto.String(string(name.Parent())),
		MessageType: []*descriptorpb.DescriptorProto{
			{Name: proto.String(string(name.Name()))},
		},
	}, nil)
	if err != nil {
		return nil, err
	}
	return dynamicpb.NewMessageType(file.Messages().Get(0)), nil
}

var projection = protojson.MarshalOptions{Resolver: reader{protoregistry.GlobalTypes}}

func Validate(p *proto_project_v1.Project) error {
	if !ValidID(p.Id) {
		return fmt.Errorf("invalid project ID %q", p.Id)
	}
	assets := map[string]bool{}
	for _, a := range p.Artifacts {
		if !ValidID(a.Id) || assets[a.Id] {
			return fmt.Errorf("invalid or duplicate artifact %q", a.Id)
		}
		if !knownTag(a.RetentionTag) {
			return fmt.Errorf("unknown retention tag for artifact %s", a.Id)
		}
		switch a.Availability {
		case proto_project_v1.Artifact_AVAILABLE, proto_project_v1.Artifact_EXPIRED:
		case proto_project_v1.Artifact_EVICTED:
			if len(a.Locations) > 0 {
				return fmt.Errorf("evicted artifact %s still has locations", a.Id)
			}
		default:
			return fmt.Errorf("unknown availability for artifact %s", a.Id)
		}
		assets[a.Id] = true
	}
	cps := map[string]*proto_project_v1.Checkpoint{}
	for _, c := range p.Checkpoints {
		if !ValidID(c.Id) || cps[c.Id] != nil {
			return fmt.Errorf("invalid or duplicate checkpoint %q", c.Id)
		}
		if !knownTag(c.RetentionTag) {
			return fmt.Errorf("unknown retention tag for checkpoint %s", c.Id)
		}
		cps[c.Id] = c
		for port, id := range c.Outputs {
			if !ValidID(port) || !assets[id] {
				return fmt.Errorf("checkpoint %s: invalid port %q or artifact %q", c.Id, port, id)
			}
		}
		if err := validateViews(c); err != nil {
			return err
		}
	}
	if id := p.PreferredCheckpointId; id != "" && cps[id] == nil {
		return fmt.Errorf("unknown preferred checkpoint %q", id)
	}
	for _, c := range p.Checkpoints {
		for _, id := range c.ParentIds {
			if id == c.Id || cps[id] == nil {
				return fmt.Errorf("invalid parent %q", id)
			}
		}
	}
	refs := map[string]bool{}
	for _, r := range p.Resources {
		key := r.Id + "@" + r.Revision
		if !ValidID(r.Id) || !ValidID(r.Revision) || refs[key] {
			return fmt.Errorf("invalid or duplicate resource %q", key)
		}
		refs[key] = true
		g := new(proto_project_v1.Graph)
		if !r.GetContent().GetTypedConfig().MessageIs(g) {
			continue
		}
		if err := r.Content.TypedConfig.UnmarshalTo(g); err != nil {
			return err
		}
		if err := validateGraph(g, assets, cps); err != nil {
			return err
		}
	}
	return nil
}

func validateViews(checkpoint *proto_project_v1.Checkpoint) error {
	for _, view := range checkpoint.Views {
		scene := new(proto_viewer_v1.Scene)
		if !view.GetTypedConfig().MessageIs(scene) {
			continue
		}
		if err := view.TypedConfig.UnmarshalTo(scene); err != nil {
			return err
		}
		layers := map[string]bool{}
		for _, layer := range scene.Layers {
			if !ValidID(layer.Id) || layers[layer.Id] {
				return fmt.Errorf("invalid or duplicate layer %s", layer.Id)
			}
			layers[layer.Id] = true
			for _, port := range layer.Sources {
				if checkpoint.Outputs[port] == "" {
					return fmt.Errorf("layer %s: missing port %s", layer.Id, port)
				}
			}
		}
	}
	return nil
}

func validateGraph(
	g *proto_project_v1.Graph,
	assets map[string]bool,
	cps map[string]*proto_project_v1.Checkpoint,
) error {
	nodes := map[string]*proto_project_v1.Node{}
	for _, n := range g.Nodes {
		if !ValidID(n.Id) || nodes[n.Id] != nil || n.GetTypedConfig().GetTypeUrl() == "" {
			return fmt.Errorf("invalid, untyped or duplicate node %q", n.Id)
		}
		nodes[n.Id] = n
		if n.CheckpointId != "" && cps[n.CheckpointId] == nil {
			return fmt.Errorf("missing checkpoint %q", n.CheckpointId)
		}
		isCheckpoint := n.TypedConfig.MessageIs(&proto_project_v1.CheckpointNode{})
		if isCheckpoint && (n.CheckpointId == "" || n.Executor != nil) {
			return fmt.Errorf("invalid checkpoint node %s", n.Id)
		}
		loader := n.TypedConfig.MessageIs(&proto_project_v1.LoaderNode{})
		if loader && (n.Executor != nil || len(n.Outputs) == 0) {
			return fmt.Errorf("loader %s requires saved outputs and no executor", n.Id)
		}
		if n.TypedConfig.MessageIs(&proto_project_v1.ViewerNode{}) {
			if err := validateViewerNode(n); err != nil {
				return fmt.Errorf("viewer node %s: %w", n.Id, err)
			}
		}
		locations := map[string]string{}
		for port, out := range n.Outputs {
			if !knownTag(out.GetRetentionTag()) {
				return fmt.Errorf("unknown retention tag for %s.%s", n.Id, port)
			}
			if loc := out.GetLocation(); loc != "" {
				_, path, ok := ParseResource(loc)
				if !ok || strings.ContainsAny(strings.ReplaceAll(path, "{attempt}", ""), "{}") {
					return fmt.Errorf("output %s.%s: expected resource:provider/path with optional {attempt}", n.Id, port)
				}
				if n.Executor == nil || out.ArtifactId != "" {
					return fmt.Errorf("output %s.%s: only computed outputs can declare a location", n.Id, port)
				}
				if prev, exists := locations[loc]; exists {
					return fmt.Errorf("node %s: outputs %s and %s share location %q", n.Id, prev, port, loc)
				}
				locations[loc] = port
			}
			if loader && out.GetArtifactId() == "" {
				return fmt.Errorf("missing loader artifact %s.%s", n.Id, port)
			}
			if loader && n.CheckpointId != "" {
				if id := cps[n.CheckpointId].Outputs[port]; id != "" && id != out.ArtifactId {
					return fmt.Errorf("conflicting loader artifact %s.%s", n.Id, port)
				}
			}
			if !ValidID(port) || (out.ArtifactId != "" && !assets[out.ArtifactId]) {
				return fmt.Errorf("invalid output %s.%s", n.Id, port)
			}
		}
	}
	for _, n := range g.Nodes {
		for port, in := range n.Dependencies {
			if !ValidID(port) {
				return fmt.Errorf("invalid port %q", port)
			}
			if id := in.GetArtifactId(); id != "" && assets[id] {
				continue
			}
			edge := in.GetUpstream()
			producer := nodes[edge.GetNodeId()]
			if producer != nil {
				saved := cps[producer.CheckpointId].GetOutputs()
				if producer.Outputs[edge.Port] != nil || saved[edge.Port] != "" {
					continue
				}
			}
			return fmt.Errorf("unresolved input %s.%s", n.Id, port)
		}
	}
	for _, link := range g.Links {
		if nodes[link.FromId] == nil || nodes[link.ToId] == nil {
			return fmt.Errorf("broken link %s -> %s", link.FromId, link.ToId)
		}
	}
	return nil
}

// Viewer nodes consume graph inputs directly. The common dependency pass
// checks each binding against the project's artifacts and producer ports.
func validateViewerNode(n *proto_project_v1.Node) error {
	if n.Executor != nil || n.CheckpointId != "" || len(n.Outputs) != 0 {
		return fmt.Errorf("cannot declare an executor, checkpoint or outputs")
	}
	if len(n.Dependencies) == 0 || len(n.Viewers) == 0 {
		return fmt.Errorf("requires at least one input and one viewer")
	}
	for i, view := range n.Viewers {
		config := view.GetTypedConfig()
		if config.GetTypeUrl() == "" {
			return fmt.Errorf("viewer %d has no type", i)
		}
		// Unknown panel types own their settings. Check the ports of built-ins.
		var ports []string
		switch {
		case config.MessageIs(&proto_viewer_v1.ViewerPanel{}):
			panel := new(proto_viewer_v1.ViewerPanel)
			if err := config.UnmarshalTo(panel); err != nil {
				return err
			}
			if !ValidID(panel.Module) {
				return fmt.Errorf("invalid viewer module %q", panel.Module)
			}
		case config.MessageIs(&proto_viewer_v1.ArtifactPanel{}):
			panel := new(proto_viewer_v1.ArtifactPanel)
			if err := config.UnmarshalTo(panel); err != nil {
				return err
			}
			ports = append(ports, panel.Port)
		case config.MessageIs(&proto_viewer_v1.ModelPanel{}):
			panel := new(proto_viewer_v1.ModelPanel)
			if err := config.UnmarshalTo(panel); err != nil {
				return err
			}
			if len(panel.Layers) == 0 {
				ports = append(ports, panel.Port)
			} else {
				if panel.Format != "points-ply" || panel.Port != "" || panel.Cameras != nil {
					return fmt.Errorf("a point collection binds points and cameras per cloud")
				}
				for _, layer := range panel.Layers {
					if !layer.GetRepresentation().GetTypedConfig().MessageIs(&proto_viewer_v1.PointCloud{}) {
						return fmt.Errorf("expected a PointCloud layer")
					}
					ports = append(ports, layer.Sources["points"])
					if poses, ok := layer.Sources["poses"]; ok {
						ports = append(ports, poses)
					}
					if n := len(layer.WorldFromLayer); n != 0 && n != 16 {
						return fmt.Errorf("world_from_layer requires a 4x4 matrix")
					}
				}
			}
			switch camera := panel.Cameras.(type) {
			case *proto_viewer_v1.ModelPanel_CameraArtifactId:
				return fmt.Errorf("bind the camera through a named input and camera_port")
			case *proto_viewer_v1.ModelPanel_CameraPort:
				ports = append(ports, camera.CameraPort)
			}
		}
		for _, port := range ports {
			if n.Dependencies[port] == nil {
				return fmt.Errorf("viewer %d references undeclared input %q", i, port)
			}
		}
	}
	return nil
}
