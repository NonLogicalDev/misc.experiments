package engine

import (
	"fmt"
	"maps"
	"slices"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

// Compose snapshots a viewer's bindings without scheduling a worker. The
// original graph revision supplies the viewers and the source of each port.
// A provider can be offline until a client asks for one of its resources.
func Compose(root, selector, id, title string) (*pb.Checkpoint, error) {
	return project.ComposeCheckpoint(root, func(p *pb.Project) (*pb.Checkpoint, error) {
		resource, graph, node, err := selectNode(p, selector)
		if err != nil {
			return nil, err
		}
		if !node.TypedConfig.MessageIs(&pb.ViewerNode{}) {
			return nil, fmt.Errorf("%s is not a viewer node", selector)
		}
		if title == "" {
			title = node.Title
		}
		cp := &pb.Checkpoint{
			Id: id, Title: title, Notes: node.Notes, Composed: true,
			Origins: []*pb.Origin{{
				Graph:  &pb.ResourceRef{Id: resource.Id, Revision: resource.Revision},
				NodeId: node.Id,
			}},
			Outputs: make(map[string]string, len(node.Dependencies)),
		}
		for _, port := range slices.Sorted(maps.Keys(node.Dependencies)) {
			artifact, parent, err := resolveInput(p, resource, graph, node.Dependencies[port])
			if err != nil {
				return nil, fmt.Errorf("input %s: %w", port, err)
			}
			if _, err := project.AvailableArtifact(p, artifact); err != nil {
				return nil, fmt.Errorf("input %s: %w", port, err)
			}
			cp.Outputs[port] = artifact
			if parent != nil && !slices.Contains(cp.ParentIds, parent.Id) {
				cp.ParentIds = append(cp.ParentIds, parent.Id)
			}
		}
		return cp, nil
	})
}
