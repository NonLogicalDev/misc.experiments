package project

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

func TestLoaderTypesAndReadOnlyInheritance(t *testing.T) {
	root := t.TempDir()
	p, graph := sampleGraph(t)
	p.Artifacts[0].MediaType = "application/zip"
	p.Resources[0].Content.TypedConfig = pack(t, graph)
	if err := createStore(root, p); err != nil {
		t.Fatal(err)
	}

	file := filepath.Join(root, "load.proto.json")
	const revision = `{
		"id":"history", "revision":"2",
		"content":{"typedConfig":{"@type":"/spheredim.project.v1.Graph","nodes":[
			{"id":"load","typedConfig":{"@type":"/spheredim.project.v1.LoaderNode"},
			 "outputs":{"cloud":{"artifactId":"points","contentType":"application/vnd.example.cloud+zip",
			                     "memberMediaTypes":["model/ply","image/jpeg"]}}},
			{"id":"inspect","typedConfig":{"@type":"/spheredim.project.v1.NoteNode"},
			 "dependencies":{
				"direct":{"artifactId":"points","mediaType":"application/octet-stream"},
				"linked":{"upstream":{"nodeId":"load","port":"cloud"},"contentType":"application/vnd.example.preview+zip"}
			 }}
		]}}
	}`
	if err := os.WriteFile(file, []byte(revision), 0600); err != nil {
		t.Fatal(err)
	}
	if err := AddGraph(root, file); err != nil {
		t.Fatal(err)
	}
	saved, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if !proto.Equal(saved.Resources[0], p.Resources[0]) {
		t.Fatal("new loader changed the previous graph revision")
	}
	asset := saved.Artifacts[0]
	members := []string{"model/ply", "image/jpeg"}
	if asset.MediaType != "application/zip" || asset.GetContentType() != "application/vnd.example.cloud+zip" ||
		!slices.Equal(asset.MemberMediaTypes, members) {
		t.Fatalf("missing loader metadata: %v", asset)
	}

	before := storedManifest(t, root)
	data, err := JSON(root)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(storedManifest(t, root), before) {
		t.Fatal("inspection changed the manifest")
	}
	var view proto_project_v1.Project
	if err := protojson.Unmarshal(data, &view); err != nil {
		t.Fatal(err)
	}
	var first, second proto_project_v1.Graph
	if err := view.Resources[0].Content.TypedConfig.UnmarshalTo(&first); err != nil {
		t.Fatal(err)
	}
	if err := view.Resources[1].Content.TypedConfig.UnmarshalTo(&second); err != nil {
		t.Fatal(err)
	}
	viaCheckpoint := first.Nodes[1].Dependencies["points"]
	if !proto.Equal(viaCheckpoint.GetUpstream(), graph.Nodes[1].Dependencies["points"].GetUpstream()) ||
		viaCheckpoint.GetContentType() != asset.GetContentType() {
		t.Fatalf("checkpoint binding: %v", viaCheckpoint)
	}
	deps := second.Nodes[1].Dependencies
	if direct := deps["direct"]; direct.GetMediaType() != "application/octet-stream" ||
		direct.GetContentType() != asset.GetContentType() || !slices.Equal(direct.MemberMediaTypes, members) {
		t.Fatalf("direct binding: %v", direct)
	}
	if linked := deps["linked"]; linked.GetMediaType() != "application/zip" ||
		linked.GetContentType() != "application/vnd.example.preview+zip" || !slices.Equal(linked.MemberMediaTypes, members) {
		t.Fatalf("upstream binding: %v", linked)
	}
}

func TestTypedAssetImport(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "walk")
	if err := Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "frames.json")
	if err := os.WriteFile(path, []byte("[]"), 0600); err != nil {
		t.Fatal(err)
	}
	types := MediaTypes{
		MediaType:        "application/json",
		ContentType:      "application/vnd.example.frames+json",
		MemberMediaTypes: []string{"image/jpeg", "image/png"},
	}
	id, err := AddTypedAsset(root, path, types)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := AddAsset(root, path, types.MediaType); err != nil || again != id {
		t.Fatalf("idempotent legacy import: %q, %v", again, err)
	}
	p, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	got := TypesOf(artifactIndex(p)[id])
	if got.MediaType != types.MediaType || got.ContentType != types.ContentType ||
		!slices.Equal(got.MemberMediaTypes, types.MemberMediaTypes) {
		t.Fatalf("imported types: %+v", got)
	}
}
