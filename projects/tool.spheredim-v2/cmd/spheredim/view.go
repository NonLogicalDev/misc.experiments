package main

import (
	"cmp"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/viewer/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

type nativeView struct {
	points     string
	poses      string
	title      string
	cameraMode string
}

func openViewer(root, checkpoint, cameraLayer string) error {
	view, err := resolveView(root, checkpoint, cameraLayer)
	if err != nil {
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	binary := filepath.Join(filepath.Dir(exe), "spheredim-view")
	cmd := exec.Command(binary, view.points, view.poses, view.title, view.cameraMode)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

func resolveView(root, checkpoint, cameraLayer string) (nativeView, error) {
	p, err := project.Load(root)
	if err != nil {
		return nativeView{}, err
	}
	if len(p.Checkpoints) == 0 {
		return nativeView{}, fmt.Errorf("project %q has no checkpoints", p.Id)
	}
	id := cmp.Or(checkpoint, p.PreferredCheckpointId, p.Checkpoints[0].Id)
	for _, cp := range p.Checkpoints {
		if cp.Id == id {
			return checkpointView(root, p, cp, cameraLayer)
		}
	}
	return nativeView{}, fmt.Errorf("unknown checkpoint %q", id)
}

// The native viewer currently accepts one point cloud and one camera layer.
// Keep both layers in the same scene, where they share a coordinate system.
func checkpointView(
	root string,
	p *proto_project_v1.Project,
	cp *proto_project_v1.Checkpoint,
	cameraLayer string,
) (nativeView, error) {
	locate := func(port string) (string, error) {
		if port == "" {
			return "-", nil
		}
		return project.Locate(root, p, cp.Outputs[port])
	}
	for _, extension := range cp.Views {
		scene := new(proto_viewer_v1.Scene)
		if !extension.GetTypedConfig().MessageIs(scene) {
			continue
		}
		if err := extension.TypedConfig.UnmarshalTo(scene); err != nil {
			return nativeView{}, err
		}
		points, poses, mode := scenePorts(scene, cameraLayer)
		if poses == "" && (cameraLayer != "" || points == "") {
			continue
		}
		view := nativeView{title: cmp.Or(cp.Title, cp.Id), cameraMode: mode}
		var err error
		view.points, err = locate(points)
		if err != nil {
			return nativeView{}, fmt.Errorf("point cloud %q: %w", points, err)
		}
		view.poses, err = locate(poses)
		if err != nil {
			return nativeView{}, fmt.Errorf("camera poses %q: %w", poses, err)
		}
		return view, nil
	}
	if cameraLayer != "" {
		return nativeView{}, fmt.Errorf("checkpoint %q has no camera layer %q with poses", cp.Id, cameraLayer)
	}
	return nativeView{}, fmt.Errorf("checkpoint %q has no visible point cloud or cameras", cp.Id)
}

func scenePorts(scene *proto_viewer_v1.Scene, cameraLayer string) (points, poses, mode string) {
	mode = "track"
	for _, layer := range scene.Layers {
		visible := layer.Visible == nil || layer.GetVisible()
		kind := layer.GetRepresentation().GetTypedConfig()
		if kind.MessageIs(&proto_viewer_v1.PointCloud{}) {
			if visible && points == "" {
				points = cmp.Or(layer.Sources["points"], layer.Sources["pointCloud"], layer.Sources["cloud"])
			}
			continue
		}
		// An explicit selection overrides the camera layer's default visibility.
		if cameraLayer != "" {
			visible = layer.Id == cameraLayer
		}
		if !visible || poses != "" || layer.Sources["poses"] == "" {
			continue
		}
		switch {
		case kind.MessageIs(&proto_viewer_v1.CameraTrack{}):
			poses = layer.Sources["poses"]
		case kind.MessageIs(&proto_viewer_v1.CameraPoses{}):
			poses = layer.Sources["poses"]
			mode = "photos"
		}
	}
	return points, poses, mode
}
