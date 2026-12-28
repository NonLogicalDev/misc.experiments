package project

import (
	"fmt"
	"os"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/viewer/v1"
)

// AddWorkspace appends a revision without replacing prior layouts or job history.
// The default viewer opens the last workspace in publication order.
func AddWorkspace(root, file string) error {
	return appendResource(root, file, &proto_viewer_v1.Workspace{})
}

func AddGraph(root, file string) error {
	return appendResource(root, file, &proto_project_v1.Graph{})
}

func appendResource(root, file string, kind proto.Message) error {
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	var resource proto_project_v1.Resource
	if err := protojson.Unmarshal(data, &resource); err != nil {
		return err
	}
	return appendRevision(root, &resource, kind, true)
}

// AppendGraph validates a proposed graph revision against the current manifest.
// Applying repeats the same checks under the writer lock.
func AppendGraph(root string, resource *proto_project_v1.Resource, apply bool) error {
	return appendRevision(root, resource, &proto_project_v1.Graph{}, apply)
}

func appendRevision(root string, resource *proto_project_v1.Resource, kind proto.Message, apply bool) error {
	if !resource.GetContent().GetTypedConfig().MessageIs(kind) {
		return fmt.Errorf("expected a %s resource", kind.ProtoReflect().Descriptor().Name())
	}
	if err := resource.Content.TypedConfig.UnmarshalTo(kind); err != nil {
		return err
	}
	edit := func(p *proto_project_v1.Project) error {
		if g, ok := kind.(*proto_project_v1.Graph); ok {
			describeLoaderAssets(p, g)
		}
		p.Resources = append(p.Resources, resource)
		return nil
	}
	if apply {
		return updateManifest(root, edit)
	}
	p, err := Load(root)
	if err != nil {
		return err
	}
	if err := edit(p); err != nil {
		return err
	}
	return Validate(p)
}

// NodeJSON projects stored fields only, without filling inferred media hints.
func NodeJSON(n *proto_project_v1.Node) ([]byte, error) {
	return projection.Marshal(n)
}
