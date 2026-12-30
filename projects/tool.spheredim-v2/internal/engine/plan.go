// Package engine binds a typed project node to a worker job.
// Only run follows these bindings. Inspection never invokes executables.
package engine

import (
	"errors"
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strings"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/example/metrics/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/worker"
)

type Input struct {
	project.MediaTypes
	Artifact string `json:"artifact"`
	Source   string `json:"source"`
	Stage    string `json:"stage,omitempty"`
	Upstream string `json:"upstream,omitempty"`
}

type Plan struct {
	Node        string                        `json:"node"`
	Type        string                        `json:"type"`
	Graph       string                        `json:"graph"`
	Revision    string                        `json:"revision"`
	Inputs      map[string]Input              `json:"inputs"`
	Outputs     map[string]string             `json:"outputs"`
	OutputTypes map[string]project.MediaTypes `json:"output_types,omitempty"`
	Tools       map[string]string             `json:"tools"`
	Job         worker.Job                    `json:"job"`

	workspace string
	server    string
	projectID string
	node      *proto_project_v1.Node
	parents   []*proto_project_v1.Checkpoint
}

// A bare node ID must be unique. A revision selector avoids guessing between branches.
func selectNode(p *proto_project_v1.Project, selector string) (
	*proto_project_v1.Resource, *proto_project_v1.Graph, *proto_project_v1.Node, error,
) {
	var resource *proto_project_v1.Resource
	var graph *proto_project_v1.Graph
	var node *proto_project_v1.Node
	for _, r := range p.Resources {
		g := new(proto_project_v1.Graph)
		if !r.GetContent().GetTypedConfig().MessageIs(g) {
			continue
		}
		if err := r.Content.TypedConfig.UnmarshalTo(g); err != nil {
			return nil, nil, nil, err
		}
		prefix := r.Id + "@" + r.Revision + "/"
		for _, n := range g.Nodes {
			if selector != n.Id && selector != prefix+n.Id {
				continue
			}
			if node != nil {
				return nil, nil, nil, errors.New("ambiguous node ID, use graph@revision/node")
			}
			resource, graph, node = r, g, n
		}
	}
	if node == nil {
		return nil, nil, nil, fmt.Errorf("unknown node %q", selector)
	}
	return resource, graph, node, nil
}

func validateOperation(n *proto_project_v1.Node) error {
	switch {
	case n.TypedConfig.MessageIs(&proto_project_v1.CommandNode{}):
		return n.TypedConfig.UnmarshalTo(&proto_project_v1.CommandNode{})
	case n.TypedConfig.MessageIs(&proto_metrics_v1.EdgeComparison{}):
		c := new(proto_metrics_v1.EdgeComparison)
		if err := n.TypedConfig.UnmarshalTo(c); err != nil {
			return err
		}
		if n.Dependencies[c.ScoresInput] == nil || n.Outputs[c.ReportOutput].GetMediaType() != "application/json" {
			return errors.New("invalid comparison ports")
		}
		return nil
	default:
		return fmt.Errorf("no runnable handler for %q", n.TypedConfig.GetTypeUrl())
	}
}

func resolveInput(
	p *proto_project_v1.Project,
	r *proto_project_v1.Resource,
	g *proto_project_v1.Graph,
	dep *proto_project_v1.Input,
) (string, *proto_project_v1.Checkpoint, error) {
	if id := dep.GetArtifactId(); id != "" {
		return id, nil, nil
	}
	edge := dep.GetUpstream()
	for _, n := range g.Nodes {
		if n.Id != edge.GetNodeId() {
			continue
		}
		if n.CheckpointId != "" {
			for _, cp := range p.Checkpoints {
				if cp.Id == n.CheckpointId && cp.Outputs[edge.Port] != "" {
					return cp.Outputs[edge.Port], cp, nil
				}
			}
		}
		if id := n.Outputs[edge.Port].GetArtifactId(); id != "" {
			return id, nil, nil
		}

		// A node may have published an output after the graph was created.
		// Never silently bind a different run after a retry.
		var producer *proto_project_v1.Checkpoint
		for _, cp := range p.Checkpoints {
			if cp.Outputs[edge.Port] == "" {
				continue
			}
			for _, origin := range cp.Origins {
				if origin.GetGraph().GetId() != r.Id || origin.GetGraph().GetRevision() != r.Revision || origin.NodeId != n.Id {
					continue
				}
				if producer != nil && producer != cp {
					return "", nil, fmt.Errorf("multiple checkpoints for %s.%s: bind a specific artifact", n.Id, edge.Port)
				}
				producer = cp
			}
		}
		if producer != nil {
			return producer.Outputs[edge.Port], producer, nil
		}
	}
	return "", nil, fmt.Errorf("no saved output for %s.%s, bind a checkpoint first", edge.GetNodeId(), edge.GetPort())
}

// commandJob checks port bindings and paths without requiring producer files.
// A new graph revision can be valid before upstream jobs have run.
func commandJob(n *proto_project_v1.Node, cmd *proto_compute_v1.Command) (worker.Job, error) {
	job := worker.Job{Argv: cmd.Argv, Inputs: map[string]string{}}
	if len(n.Dependencies) != len(cmd.Inputs) {
		return job, errors.New("command ports must match node ports")
	}
	for _, port := range slices.Sorted(maps.Keys(n.Dependencies)) {
		name := cmd.Inputs[port]
		if _, duplicate := job.Inputs[name]; name == "" || duplicate {
			return job, fmt.Errorf("missing or duplicate input binding %s", port)
		}
		job.Inputs[name] = ""
	}
	for _, port := range slices.Sorted(maps.Keys(n.Outputs)) {
		if loc := n.Outputs[port].Location; loc != "" {
			if _, local := cmd.Outputs[port]; local {
				return job, fmt.Errorf("output %s declares both a resource location and a local command output", port)
			}
			if job.OutputLocations == nil {
				job.OutputLocations = map[string]string{}
			}
			job.OutputLocations[port] = loc
			continue
		}
		name := cmd.Outputs[port]
		if name == "" {
			return job, fmt.Errorf("missing output binding %s", port)
		}
		job.Outputs = append(job.Outputs, name)
	}
	if len(job.Outputs) != len(cmd.Outputs) {
		return job, errors.New("command outputs must match local node outputs")
	}
	if cmd.StdoutPort != "" {
		job.Stdout = cmd.Outputs[cmd.StdoutPort]
		if job.Stdout == "" {
			return job, errors.New("unknown stdout port")
		}
	}
	return job, job.Validate()
}

func Resolve(root, selector string) (*Plan, error) {
	return ResolveWithResources(root, selector, nil)
}

// ResolveWithResources applies trusted worker bindings by exact artifact ID.
// Keep the graph's resolved IDs and parents for receipts and retention checks.
func ResolveWithResources(root, selector string, resources map[string]worker.Resource) (*Plan, error) {
	return ResolveWithServer(root, selector, resources, "")
}

// Only the caller can select an API origin. Planning does not contact it.
func ResolveWithServer(root, selector string, resources map[string]worker.Resource, server string) (*Plan, error) {
	if server != "" {
		if err := validateServer(server); err != nil {
			return nil, err
		}
		server = strings.TrimRight(server, "/")
	}
	p, err := project.Load(root)
	if err != nil {
		return nil, err
	}
	if err = project.Validate(p); err != nil {
		return nil, err
	}
	r, g, n, err := selectNode(p, selector)
	if err != nil {
		return nil, err
	}
	if err = validateOperation(n); err != nil {
		return nil, err
	}
	project.InheritMediaTypes(p, g)
	cmd := new(proto_compute_v1.Command)
	if err = n.GetExecutor().GetTypedConfig().UnmarshalTo(cmd); err != nil {
		return nil, fmt.Errorf("expected native command executor: %w", err)
	}
	env := new(proto_compute_v1.Native)
	if err = cmd.GetEnvironment().GetTypedConfig().UnmarshalTo(env); err != nil {
		return nil, fmt.Errorf("expected native environment: %w", err)
	}
	job, err := commandJob(n, cmd)
	if err != nil {
		return nil, err
	}
	plan := &Plan{
		workspace:   root,
		server:      server,
		projectID:   p.Id,
		node:        n,
		Node:        n.Id,
		Type:        n.TypedConfig.TypeUrl,
		Graph:       r.Id,
		Revision:    r.Revision,
		Inputs:      map[string]Input{},
		Outputs:     map[string]string{},
		OutputTypes: map[string]project.MediaTypes{},
		Tools:       env.Tools,
		Job:         job,
	}
	for _, port := range slices.Sorted(maps.Keys(n.Dependencies)) {
		dep := n.Dependencies[port]
		id, parent, err := resolveInput(p, r, g, dep)
		if err != nil {
			return nil, err
		}
		if parent != nil && !slices.Contains(plan.parents, parent) {
			plan.parents = append(plan.parents, parent)
		}
		name := cmd.Inputs[port]
		in := Input{
			MediaTypes: project.TypesOf(dep),
			Artifact:   id,
			Stage:      "inputs/" + name,
		}
		resource, bound := resources[id]
		if bound {
			if _, err := project.AvailableArtifact(p, id); err != nil {
				return nil, fmt.Errorf("input %s: %w", port, err)
			}
		} else {
			file, err := project.Locate(root, p, id)
			var ref *project.ResourceLocation
			switch {
			case err == nil:
				plan.Job.Inputs[name] = file
				in.Source = file
			case server != "" && errors.As(err, &ref):
				resource.URL = resourceURL(server, ref.Provider, ref.Path)
				bound = true
			default:
				return nil, fmt.Errorf("input %s: %w", port, err)
			}
		}
		if bound {
			if plan.Job.Resources == nil {
				plan.Job.Resources = make(map[string]worker.Resource)
			}
			plan.Job.Resources[name] = resource
			delete(plan.Job.Inputs, name)
			in.Source = resource.Path
			if in.Source == "" {
				in.Source = resource.URL
			}
			if resource.Direct {
				in.Stage = ""
			}
		}
		if e := dep.GetUpstream(); e != nil {
			in.Upstream = e.NodeId + "." + e.Port
		}
		plan.Inputs[port] = in
	}
	if err := plan.Job.Validate(); err != nil {
		return nil, err
	}
	for _, port := range slices.Sorted(maps.Keys(n.Outputs)) {
		if loc, external := job.OutputLocations[port]; external {
			plan.Outputs[port] = loc
		} else {
			plan.Outputs[port] = filepath.ToSlash(filepath.Join("attempts", "{attempt}", "outputs", cmd.Outputs[port]))
		}
		plan.OutputTypes[port] = project.TypesOf(n.Outputs[port])
	}
	return plan, nil
}

func (p *Plan) outputPath(port, id string) string {
	return strings.Replace(p.Outputs[port], "{attempt}", id, 1)
}
