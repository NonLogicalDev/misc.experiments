package project

import (
	"fmt"

	pb "github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

type TagSelection struct {
	Checkpoints []string
	Artifacts   []string
	Tag         pb.RetentionTag
}

type TagChange struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	Before string `json:"before"`
	After  string `json:"after"`
}

type TagReport struct {
	Applied bool        `json:"applied"`
	Changes []TagChange `json:"changes"`
}

func knownTag(tag pb.RetentionTag) bool {
	_, ok := pb.RetentionTag_name[int32(tag)]
	return ok
}

// Tag edits classification only. A checkpoint may share any output with other
// checkpoints, so each artifact must be selected explicitly.
func Tag(root string, selection TagSelection, apply bool) (*TagReport, error) {
	if !knownTag(selection.Tag) {
		return nil, fmt.Errorf("unknown retention tag %d", selection.Tag)
	}
	if len(selection.Checkpoints)+len(selection.Artifacts) == 0 {
		return nil, fmt.Errorf("select at least one checkpoint or artifact")
	}
	report := &TagReport{Changes: []TagChange{}}
	edit := func(p *pb.Project) error {
		checkpoints := make(map[string]*pb.RetentionTag, len(p.Checkpoints))
		artifacts := make(map[string]*pb.RetentionTag, len(p.Artifacts))
		for _, c := range p.Checkpoints {
			checkpoints[c.Id] = &c.RetentionTag
		}
		for _, a := range p.Artifacts {
			artifacts[a.Id] = &a.RetentionTag
		}
		set := func(kind string, ids []string, index map[string]*pb.RetentionTag) error {
			for _, id := range ids {
				tag := index[id]
				if tag == nil {
					return fmt.Errorf("unknown %s %q", kind, id)
				}
				if *tag == selection.Tag {
					continue
				}
				report.Changes = append(report.Changes, TagChange{Kind: kind, ID: id, Before: tag.String(), After: selection.Tag.String()})
				*tag = selection.Tag
			}
			return nil
		}
		if err := set("checkpoint", selection.Checkpoints, checkpoints); err != nil {
			return err
		}
		return set("artifact", selection.Artifacts, artifacts)
	}
	if apply {
		if err := updateManifest(root, edit); err != nil {
			return nil, err
		}
		report.Applied = true
	} else {
		p, err := Load(root)
		if err != nil {
			return nil, err
		}
		if err = edit(p); err != nil {
			return nil, err
		}
		if err = Validate(p); err != nil {
			return nil, err
		}
	}
	return report, nil
}
