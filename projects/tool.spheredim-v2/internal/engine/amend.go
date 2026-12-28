package engine

import (
	"encoding/json"
	"errors"
	"fmt"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	metrics "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/example/metrics/v1"
	compute "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

type Amendment struct {
	Source  string          `json:"source"`
	Target  string          `json:"target"`
	Applied bool            `json:"applied"`
	Before  json.RawMessage `json:"before"`
	After   json.RawMessage `json:"after"`
}

// Patch the binary node directly. Rebuilding it from inspector JSON would lose
// unknown protobuf fields and the contents of unregistered extensions.
func patchNode(n *pb.Node, patch []byte) error {
	var replacement pb.Node
	if err := protojson.Unmarshal(patch, &replacement); err != nil {
		return fmt.Errorf("invalid node patch: %w", err)
	}
	// Proto3 does not track presence for empty strings, maps or repeated
	// fields. Keep the keys so explicit clears work as well as replacements.
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(patch, &fields); err != nil {
		return err
	}
	dst, src := n.ProtoReflect(), replacement.ProtoReflect()
	descriptor := dst.Descriptor().Fields()
	for key := range fields {
		field := descriptor.ByJSONName(key)
		if field == nil {
			field = descriptor.ByTextName(key)
		}
		if field == nil {
			return fmt.Errorf("unknown node field %q", key)
		}
		if src.Has(field) {
			dst.Set(field, src.Get(field))
		} else {
			dst.Clear(field)
		}
	}
	return nil
}

// AmendNode appends a copy of the selected immutable graph. It never resolves
// files or schedules jobs. Existing attempt origins stay on the source revision.
func AmendNode(root, selector, revision string, patch []byte, apply bool) (*Amendment, error) {
	p, err := project.Load(root)
	if err != nil {
		return nil, err
	}
	r, graph, n, err := selectNode(p, selector)
	if err != nil {
		return nil, err
	}
	before := proto.CloneOf(n)
	if err := patchNode(n, patch); err != nil {
		return nil, err
	}
	if n.Id != before.Id {
		return nil, errors.New("cannot change the node ID")
	}
	if proto.Equal(before, n) {
		return nil, errors.New("patch makes no changes")
	}
	cmd := new(compute.Command)
	builtin := n.TypedConfig.MessageIs(&pb.CommandNode{}) || n.TypedConfig.MessageIs(&metrics.EdgeComparison{})
	if builtin {
		if err := validateOperation(n); err != nil {
			return nil, err
		}
	}
	if builtin || n.GetExecutor().GetTypedConfig().MessageIs(cmd) {
		if err := n.GetExecutor().GetTypedConfig().UnmarshalTo(cmd); err != nil {
			return nil, fmt.Errorf("expected a command executor: %w", err)
		}
		if cmd.GetEnvironment().GetTypedConfig().GetTypeUrl() == "" {
			return nil, errors.New("missing command environment")
		}
		if _, err := commandJob(n, cmd); err != nil {
			return nil, err
		}
	}
	change := &Amendment{
		Source:  r.Id + "@" + r.Revision + "/" + n.Id,
		Target:  r.Id + "@" + revision + "/" + n.Id,
		Applied: apply,
	}
	change.Before, err = project.NodeJSON(before)
	if err != nil {
		return nil, err
	}
	change.After, err = project.NodeJSON(n)
	if err != nil {
		return nil, err
	}
	next := proto.CloneOf(r)
	next.Revision = revision
	next.Content.TypedConfig.Value, err = (proto.MarshalOptions{Deterministic: true}).Marshal(graph)
	if err != nil {
		return nil, err
	}
	if err := project.AppendGraph(root, next, apply); err != nil {
		return nil, err
	}
	return change, nil
}
