package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/worker"
)

var version = regexp.MustCompile(`[0-9]+(\.[0-9]+)+`)

func checkTools(ctx context.Context, tools map[string]string) error {
	for name, want := range tools {
		if _, err := exec.LookPath(name); err != nil {
			return err
		}
		if want == "" {
			continue
		}
		data, err := exec.CommandContext(ctx, name, "--version").CombinedOutput()
		if err != nil {
			return fmt.Errorf("%s --version: %w", name, err)
		}
		got := version.FindString(string(data))
		if got != want && !strings.HasPrefix(got, want+".") {
			return fmt.Errorf("%s requires %s, found %q", name, want, got)
		}
	}
	return nil
}

func localOutputSize(file, mediaType string) (*uint64, error) {
	info, err := os.Stat(file)
	if err != nil {
		return nil, err
	}
	if mediaType == "application/json" {
		data, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		if !json.Valid(data) {
			return nil, errors.New("invalid JSON output")
		}
	}
	return proto.Uint64(uint64(info.Size())), nil
}

func (p *Plan) publish(ctx context.Context, id string, rec *proto_compute_v1.Receipt) (string, error) {
	state := rec.State
	cp := &proto_project_v1.Checkpoint{
		Id:      "cp-" + id,
		Title:   p.node.Title,
		Notes:   p.node.Notes,
		Origins: []*proto_project_v1.Origin{state.Origin},
		Outputs: map[string]string{},
	}
	for _, parent := range p.parents {
		cp.ParentIds = append(cp.ParentIds, parent.Id)
	}
	// An unambiguous parent provides context for a new report. Never guess
	// how to align independent scenes or reuse a view of overwritten outputs.
	if len(p.parents) == 1 {
		src := p.parents[0]
		cp.Views = src.Views
		maps.Copy(cp.Outputs, src.Outputs)
	}
	var assets []*proto_project_v1.Artifact
	outputs := map[string]string{}
	for i, port := range slices.Sorted(maps.Keys(p.Outputs)) {
		output := p.node.Outputs[port]
		path, external := rec.OutputLocations[port]
		var size *uint64
		var err error
		if external {
			size, err = p.verifyResource(ctx, path)
		} else {
			path = p.outputPath(port, id)
			size, err = localOutputSize(filepath.Join(p.workspace, path), output.MediaType)
		}
		if err != nil {
			return "", fmt.Errorf("output %s: %w", port, err)
		}
		a := &proto_project_v1.Artifact{
			Id:               fmt.Sprintf("%s-%d", id, i),
			MediaType:        output.MediaType,
			ContentType:      output.ContentType,
			MemberMediaTypes: output.MemberMediaTypes,
			Locations:        []string{path},
			SizeBytes:        size,
			RetentionTag:     output.RetentionTag,
		}
		assets = append(assets, a)
		if _, shadowed := cp.Outputs[port]; shadowed {
			cp.Views = nil
		}
		cp.Outputs[port] = a.Id
		outputs[port] = a.Id
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := project.Publish(p.workspace, cp, assets); err != nil {
		return "", err
	}
	state.Outputs = outputs
	return cp.Id, nil
}

func (p *Plan) Run(ctx context.Context) (*proto_compute_v1.Receipt, error) {
	attempts := filepath.Join(p.workspace, "attempts")
	if err := os.MkdirAll(attempts, 0700); err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp(attempts, time.Now().UTC().Format("20060102T150405.000000000Z-"))
	if err != nil {
		return nil, err
	}
	id := filepath.Base(dir)
	state := &proto_compute_v1.AttemptState{
		ProjectId: p.projectID,
		StartedAt: timestamppb.Now(),
		Status:    proto.String("running"),
		WorkerId:  "local",
		Origin: &proto_project_v1.Origin{
			Graph:     &proto_project_v1.ResourceRef{Id: p.Graph, Revision: p.Revision},
			NodeId:    p.Node,
			AttemptId: id,
		},
		LogStreams: []string{"run.log"},
	}
	rec := &proto_compute_v1.Receipt{
		State:           state,
		Inputs:          map[string]string{},
		OutputLocations: p.Job.ResolveOutputLocations(id),
	}
	for port, in := range p.Inputs {
		rec.Inputs[port] = in.Artifact
	}
	if err = project.SaveReceipt(dir, rec); err != nil {
		return nil, err
	}
	if err = p.checkProviders(ctx); err == nil {
		err = checkTools(ctx, p.Tools)
	}
	if err == nil {
		var code int
		code, err = worker.RunWithProgress(ctx, p.Job, dir, func(progress *proto_compute_v1.Progress) {
			state.Progress = progress
			// A transient reporting failure must not abort the command. The
			// terminal receipt below still carries the latest measurement.
			if saveErr := project.SaveReceipt(dir, rec); saveErr != nil {
				fmt.Fprintf(os.Stderr, "record progress for %s: %v\n", id, saveErr)
			}
		})
		if code >= 0 {
			rec.ExitCode = proto.Int32(int32(code))
		}
		if err == nil && code != 0 {
			err = fmt.Errorf("command exited with code %d", code)
		}
	}
	if err == nil {
		err = ctx.Err()
	}
	if err == nil {
		rec.CheckpointId, err = p.publish(ctx, id, rec)
	}
	state.Status = proto.String("complete")
	if err != nil {
		rec.Error = err.Error()
		state.Status = proto.String("failed")
		if ctx.Err() != nil {
			state.Status = proto.String("canceled")
		}
	}
	// Keep a short terminal record even when stdout was a declared artifact.
	logPath := filepath.Join(dir, "run.log")
	if f, e := os.OpenFile(logPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600); e == nil {
		fmt.Fprintf(worker.NewLogWriter(f), "[%s] %s · %s %s\n", state.GetStatus(), p.Node, rec.CheckpointId, rec.Error)
		f.Close()
	}
	return rec, errors.Join(err, project.SaveReceipt(dir, rec))
}
