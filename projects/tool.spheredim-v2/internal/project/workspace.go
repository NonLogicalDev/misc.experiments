package project

import (
	"fmt"
	"os"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/viewer/v1"
	"google.golang.org/protobuf/encoding/protojson"
)

// AddWorkspace appends a revision without replacing prior layouts or job history.
// The default viewer opens the last workspace in publication order.
func AddWorkspace(root, file string) error {
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	var resource proto_project_v1.Resource
	if err := protojson.Unmarshal(data, &resource); err != nil {
		return err
	}
	if !resource.GetContent().GetTypedConfig().MessageIs(&proto_viewer_v1.Workspace{}) {
		return fmt.Errorf("expected a Workspace resource")
	}
	return updateManifest(root, func(p *proto_project_v1.Project) { p.Resources = append(p.Resources, &resource) })
}
