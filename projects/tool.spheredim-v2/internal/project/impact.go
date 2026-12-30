package project

import (
	"database/sql"
	"fmt"

	compute "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	viewer "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/viewer/v1"
	"google.golang.org/protobuf/proto"
)

// Report consumers of the bytes separately from immutable records of past runs.
// A downstream output is independent once published. Never cascade through it.
type ArtifactImpact struct {
	RetentionTag string   `json:"retentionTag,omitempty"`
	ID           string   `json:"id"`
	Availability string   `json:"availability"`
	Files        []string `json:"files,omitempty"`
	Missing      []string `json:"missing,omitempty"`
	Bytes        int64    `json:"bytes"`
	Checkpoints  []string `json:"checkpoints,omitempty"`
	Graphs       []string `json:"graphs,omitempty"`
	Tabs         []string `json:"tabs,omitempty"`
	Attempts     []string `json:"attempts,omitempty"`
	Blockers     []string `json:"blockers,omitempty"`
}

type impacts map[string]*ArtifactImpact

func (out impacts) references(tx *sql.Tx, p *pb.Project) error {
	cps := map[string]*pb.Checkpoint{}
	for _, cp := range p.Checkpoints {
		cps[cp.Id] = cp
	}
	// Mirror the viewer's single-parent inheritance and port shadowing.
	outputs := map[string]map[string]string{}
	for _, cp := range p.Checkpoints {
		ports := map[string]string{}
		seen := map[string]bool{}
		for c := cp; c != nil && !seen[c.Id]; {
			seen[c.Id] = true
			for port, id := range c.Outputs {
				if ports[port] == "" {
					ports[port] = id
				}
			}
			if c.Composed || len(c.ParentIds) != 1 {
				break
			}
			c = cps[c.ParentIds[0]]
		}
		outputs[cp.Id] = ports
		for port, id := range ports {
			if a := out[id]; a != nil {
				a.Checkpoints = append(a.Checkpoints, cp.Id+"."+port)
				if cp.Id == p.PreferredCheckpointId {
					a.Blockers = append(a.Blockers, "preferred checkpoint "+cp.Id+"."+port)
				}
			}
		}
	}
	var latest *pb.Resource
	for _, r := range p.Resources {
		if r.GetContent().GetTypedConfig().MessageIs(&viewer.Workspace{}) {
			latest = r
		}
	}
	for _, r := range p.Resources {
		key := r.Id + "@" + r.Revision
		cfg := r.GetContent().GetTypedConfig()
		switch {
		case cfg.MessageIs(&pb.Graph{}):
			var g pb.Graph
			if err := cfg.UnmarshalTo(&g); err != nil {
				return err
			}
			out.graph(key, &g, outputs, p.Checkpoints)
		case cfg.MessageIs(&viewer.Workspace{}):
			var w viewer.Workspace
			if err := cfg.UnmarshalTo(&w); err != nil {
				return err
			}
			for _, window := range w.Windows {
				for _, tab := range window.Tabs {
					out.layout(key+"/"+window.Id+"/"+tab.Title, tab.Root, outputs, p.PreferredCheckpointId, latest == r)
				}
			}
		}
	}
	rows, err := tx.Query("SELECT id,status,receipt FROM attempts")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, status string
		var data []byte
		if err := rows.Scan(&id, &status, &data); err != nil {
			return err
		}
		var rec compute.Receipt
		if err := proto.Unmarshal(data, &rec); err != nil {
			return err
		}
		for port, value := range rec.Inputs {
			if a := out[value]; a != nil {
				a.Attempts = append(a.Attempts, id+" ("+status+") input "+port)
				if status == "running" {
					a.Blockers = append(a.Blockers, "running attempt "+id)
				}
			}
		}
		for port, value := range rec.GetState().GetOutputs() {
			if a := out[value]; a != nil {
				a.Attempts = append(a.Attempts, id+" ("+status+") output "+port)
			}
		}
	}
	return rows.Err()
}

func (out impacts) graph(key string, g *pb.Graph, outputs map[string]map[string]string, cps []*pb.Checkpoint) {
	// Include every matching published run when the producer is ambiguous.
	sources := map[string]map[string][]string{}
	for _, n := range g.Nodes {
		ports := map[string][]string{}
		sources[n.Id] = ports
		for port, id := range outputs[n.CheckpointId] {
			ports[port] = []string{id}
		}
		for port, o := range n.Outputs {
			if o.ArtifactId != "" {
				ports[port] = []string{o.ArtifactId}
			}
		}
		for _, cp := range cps {
			for _, origin := range cp.Origins {
				if origin.NodeId != n.Id || origin.GetGraph().GetId()+"@"+origin.GetGraph().GetRevision() != key {
					continue
				}
				for port, id := range cp.Outputs {
					if n.Outputs[port] != nil && n.Outputs[port].ArtifactId == "" && outputs[n.CheckpointId][port] == "" {
						ports[port] = append(ports[port], id)
					}
				}
			}
		}
		for port, ids := range ports {
			for _, id := range ids {
				if a := out[id]; a != nil {
					a.Graphs = append(a.Graphs, key+"/"+n.Id+" output "+port)
				}
			}
		}
		for _, v := range n.Viewers {
			if a := out[cameraID(v)]; a != nil {
				a.Graphs = append(a.Graphs, key+"/"+n.Id+" camera")
			}
		}
	}
	for _, n := range g.Nodes {
		for port, in := range n.Dependencies {
			ids := []string{in.GetArtifactId()}
			if ref := in.GetUpstream(); ref != nil {
				ids = sources[ref.NodeId][ref.Port]
			}
			for _, id := range ids {
				if a := out[id]; a != nil {
					a.Graphs = append(a.Graphs, key+"/"+n.Id+" input "+port)
				}
			}
		}
	}
}

func cameraID(ext *pb.Extension) string {
	var model viewer.ModelPanel
	if cfg := ext.GetTypedConfig(); cfg.MessageIs(&model) && cfg.UnmarshalTo(&model) == nil {
		return model.GetCameraArtifactId()
	}
	return ""
}

func (out impacts) layout(key string, l *viewer.Layout, outputs map[string]map[string]string, preferred string, current bool) {
	if split := l.GetSplit(); split != nil {
		out.layout(key, split.First, outputs, preferred, current)
		out.layout(key, split.Second, outputs, preferred, current)
		return
	}
	panel := l.GetPanel()
	if panel == nil {
		return
	}
	record := func(port, id string) {
		if a := out[id]; a != nil {
			name := fmt.Sprintf("%s/%s.%s", key, panel.Id, port)
			a.Tabs = append(a.Tabs, name)
			if current {
				a.Blockers = append(a.Blockers, "current workspace "+name)
			}
		}
	}
	for port, id := range panel.Inputs {
		record(port, id)
	}
	record("camera", cameraID(panel.Component))
	if len(panel.Inputs) > 0 {
		return
	}
	cp := panel.CheckpointId
	if cp == "" {
		cp = preferred
	}
	ports := outputs[cp]
	cfg := panel.GetComponent().GetTypedConfig()
	var model viewer.ModelPanel
	var file viewer.ArtifactPanel
	switch {
	case cfg.MessageIs(&model) && cfg.UnmarshalTo(&model) == nil:
		record(model.Port, ports[model.Port])
		record(model.GetCameraPort(), ports[model.GetCameraPort()])
		for _, layer := range model.Layers {
			for _, port := range layer.Sources {
				record(port, ports[port])
			}
		}
	case cfg.MessageIs(&file) && cfg.UnmarshalTo(&file) == nil:
		record(file.Port, ports[file.Port])
	case panel.CheckpointId != "" || cfg.MessageIs(&viewer.Viewport{}):
		for port, id := range ports {
			record(port, id)
		}
	}
}
