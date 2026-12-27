package main

import (
	"path/filepath"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/anypb"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/viewer/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func localAsset(t *testing.T, root, id string) string {
	t.Helper()
	path, err := project.AssetPath(root, id)
	if err != nil {
		t.Fatal(err)
	}
	return path
}

func TestResolveView(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	view, err := resolveView(root, "", "")
	if err != nil {
		t.Fatal(err)
	}
	want := nativeView{
		points:     localAsset(t, root, "points"),
		poses:      localAsset(t, root, "pose-set"),
		title:      "Synthetic scene",
		cameraMode: "track",
	}
	if view != want {
		t.Fatalf("preferred checkpoint: got %+v, want %+v", view, want)
	}

	// The checkpoint port, layer name and artifact ID can all differ.
	kind, err := anypb.New(&proto_viewer_v1.CameraTrack{})
	if err != nil {
		t.Fatal(err)
	}
	layer := &proto_viewer_v1.Layer{
		Id:             "route",
		Sources:        map[string]string{"poses": "path"},
		Representation: &proto_project_v1.Extension{TypedConfig: kind},
	}
	scene, err := anypb.New(&proto_viewer_v1.Scene{Layers: []*proto_viewer_v1.Layer{layer}})
	if err != nil {
		t.Fatal(err)
	}
	cp := &proto_project_v1.Checkpoint{
		Id:      "track-only",
		Outputs: map[string]string{"path": "pose-set"},
		Views:   []*proto_project_v1.Extension{{TypedConfig: scene}},
	}
	if err := project.Publish(root, cp, nil); err != nil {
		t.Fatal(err)
	}
	track, err := resolveView(root, cp.Id, "route")
	if err != nil {
		t.Fatal(err)
	}
	if track.points != "-" || track.poses != want.poses || track.title != cp.Id {
		t.Fatalf("unexpected track-only view: %+v", track)
	}
	if err := project.Publish(root, &proto_project_v1.Checkpoint{Id: "empty"}, nil); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"empty", "missing"} {
		if _, err := resolveView(root, id, ""); err == nil {
			t.Errorf("accepted unviewable checkpoint %q", id)
		}
	}
}

func TestCameraLayerChoosesMatchingScene(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	extension := func(message proto.Message) *proto_project_v1.Extension {
		t.Helper()
		config, err := anypb.New(message)
		if err != nil {
			t.Fatal(err)
		}
		return &proto_project_v1.Extension{TypedConfig: config}
	}
	route := &proto_viewer_v1.Layer{
		Id:             "walk",
		Representation: extension(&proto_viewer_v1.CameraTrack{}),
		Sources:        map[string]string{"poses": "path"},
	}
	images := &proto_viewer_v1.Layer{
		Id:             "still-cameras",
		Representation: extension(&proto_viewer_v1.CameraPoses{}),
		Sources:        map[string]string{"poses": "samples"},
		Visible:        proto.Bool(false),
	}
	cloud := &proto_viewer_v1.Layer{
		Id:             "cloud",
		Representation: extension(&proto_viewer_v1.PointCloud{}),
		Sources:        map[string]string{"points": "xyz"},
	}
	cp := &proto_project_v1.Checkpoint{
		Id:      "two-scenes",
		Outputs: map[string]string{"path": "pose-set", "samples": "pose-set", "xyz": "points"},
		Views: []*proto_project_v1.Extension{
			extension(&proto_viewer_v1.Scene{Layers: []*proto_viewer_v1.Layer{route}}),
			extension(&proto_viewer_v1.Scene{Layers: []*proto_viewer_v1.Layer{images, cloud}}),
		},
	}
	if err := project.Publish(root, cp, nil); err != nil {
		t.Fatal(err)
	}
	track, err := resolveView(root, cp.Id, "")
	if err != nil {
		t.Fatal(err)
	}
	if track.cameraMode != "track" || track.points != "-" || track.poses != localAsset(t, root, "pose-set") {
		t.Fatalf("first scene must not inherit a cloud from another scene: %+v", track)
	}
	photos, err := resolveView(root, cp.Id, images.Id)
	if err != nil {
		t.Fatal(err)
	}
	if photos.cameraMode != "photos" || photos.points != localAsset(t, root, "points") || photos.poses != localAsset(t, root, "pose-set") {
		t.Fatalf("wrong photo scene: %+v", photos)
	}
	for _, id := range []string{"absent", cloud.Id} {
		if _, err := resolveView(root, cp.Id, id); err == nil {
			t.Errorf("accepted wrong camera layer %q", id)
		}
	}
}
