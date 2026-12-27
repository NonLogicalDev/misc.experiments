package project

import (
	"maps"
	"slices"

	"google.golang.org/protobuf/proto"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

// MediaTypes describes a single file or a collection in a CLI import or plan.
type MediaTypes struct {
	MediaType        string   `json:"media_type,omitempty"`
	ContentType      string   `json:"content_type,omitempty"`
	MemberMediaTypes []string `json:"member_media_types,omitempty"`
}

func artifactIndex(p *proto_project_v1.Project) map[string]*proto_project_v1.Artifact {
	assets := make(map[string]*proto_project_v1.Artifact, len(p.Artifacts))
	for _, a := range p.Artifacts {
		assets[a.Id] = a
	}
	return assets
}

// InheritMediaTypes fills gaps on an unpacked graph for inspection or planning.
// Explicit input hints win over output hints, then saved artifact metadata.
func InheritMediaTypes(p *proto_project_v1.Project, g *proto_project_v1.Graph) {
	assets := artifactIndex(p)
	checkpoints := make(map[string]*proto_project_v1.Checkpoint, len(p.Checkpoints))
	for _, cp := range p.Checkpoints {
		checkpoints[cp.Id] = cp
	}
	nodes := make(map[string]*proto_project_v1.Node, len(g.Nodes))
	for _, n := range g.Nodes {
		nodes[n.Id] = n
		for port, out := range n.Outputs {
			id := out.ArtifactId
			if id == "" {
				id = checkpoints[n.CheckpointId].GetOutputs()[port]
			}
			if a := assets[id]; a != nil {
				if out.MediaType == "" {
					out.MediaType = a.MediaType
				}
				if out.ContentType == nil {
					out.ContentType = a.ContentType
				}
				if len(out.MemberMediaTypes) == 0 {
					out.MemberMediaTypes = a.MemberMediaTypes
				}
			}
		}
	}
	for _, n := range g.Nodes {
		for _, in := range n.Dependencies {
			if ref := in.GetUpstream(); ref != nil {
				producer := nodes[ref.NodeId]
				out := producer.GetOutputs()[ref.Port]
				inheritInput(in, out)
				// A checkpoint can expose a saved port without a graph output.
				id := checkpoints[producer.GetCheckpointId()].GetOutputs()[ref.Port]
				inheritInput(in, assets[id])
			} else {
				inheritInput(in, assets[in.GetArtifactId()])
			}
		}
	}
}

type mediaSource interface {
	GetMediaType() string
	GetContentType() string
	GetMemberMediaTypes() []string
}

// TypesOf projects an input, output or artifact onto the same plan fields.
func TypesOf(source mediaSource) MediaTypes {
	return MediaTypes{
		MediaType:        source.GetMediaType(),
		ContentType:      source.GetContentType(),
		MemberMediaTypes: source.GetMemberMediaTypes(),
	}
}

func inheritInput(in *proto_project_v1.Input, source mediaSource) {
	if in.MediaType == nil && source.GetMediaType() != "" {
		in.MediaType = proto.String(source.GetMediaType())
	}
	if in.ContentType == nil && source.GetContentType() != "" {
		in.ContentType = proto.String(source.GetContentType())
	}
	if len(in.MemberMediaTypes) == 0 {
		in.MemberMediaTypes = source.GetMemberMediaTypes()
	}
}

// Only explicit loader declarations can describe a previously untyped
// artifact. Never rewrite transport metadata or existing graph revisions.
func describeLoaderAssets(p *proto_project_v1.Project, g *proto_project_v1.Graph) {
	assets := artifactIndex(p)
	for _, n := range g.Nodes {
		if !n.GetTypedConfig().MessageIs(&proto_project_v1.LoaderNode{}) {
			continue
		}
		for _, port := range slices.Sorted(maps.Keys(n.Outputs)) {
			out := n.Outputs[port]
			a := assets[out.ArtifactId]
			if a == nil {
				continue // Validate reports missing bindings before commit.
			}
			if a.ContentType == nil {
				a.ContentType = out.ContentType
			}
			if len(a.MemberMediaTypes) == 0 {
				a.MemberMediaTypes = out.MemberMediaTypes
			}
		}
	}
}
