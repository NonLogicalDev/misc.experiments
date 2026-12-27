package project

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"google.golang.org/protobuf/proto"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

func storedManifest(t *testing.T, root string) []byte {
	t.Helper()
	db, err := openDB(root, "ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var data []byte
	if err := db.QueryRow("SELECT manifest FROM project WHERE id = 1").Scan(&data); err != nil {
		t.Fatal(err)
	}
	return data
}

func TestInitStoresManifestAndSeparateMedia(t *testing.T) {
	root := filepath.Join(t.TempDir(), "Walk #1 100%")
	if err := Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	var p proto_project_v1.Project
	if err := proto.Unmarshal(storedManifest(t, root), &p); err != nil {
		t.Fatal(err)
	}
	if len(p.Artifacts) == 0 {
		t.Fatal("missing walk artifacts")
	}
	files := map[string]string{"points": "points.ply", "scores": "scores.json", "pose-set": "poses.json", "program": "edge.jq"}
	for _, a := range p.Artifacts {
		path, err := AssetPath(root, a.Id)
		if err != nil {
			t.Fatal(err)
		}
		source, err := os.ReadFile(filepath.Join("../../examples/walk", files[a.Id]))
		if err != nil {
			t.Fatal(err)
		}
		hash := fmt.Sprintf("%x", sha256.Sum256(source))
		if a.Digest != "sha256:"+hash || filepath.Base(filepath.Dir(path)) != "assets" || filepath.Base(path) != hash[:12]+"-"+files[a.Id] {
			t.Fatalf("unexpected media path %s", path)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "project.pb")); !os.IsNotExist(err) {
		t.Fatalf("unexpected standalone manifest: %v", err)
	}
}

func TestConcurrentPublication(t *testing.T) {
	root := t.TempDir()
	if err := createStore(root, &proto_project_v1.Project{Id: "test"}); err != nil {
		t.Fatal(err)
	}
	const workers = 8
	start := make(chan struct{})
	results := make(chan error, workers)
	for i := range workers {
		go func() {
			cp := &proto_project_v1.Checkpoint{Id: fmt.Sprintf("run-%d", i)}
			<-start
			results <- Publish(root, cp, nil)
		}()
	}
	close(start)
	for range workers {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	p, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Checkpoints) != workers {
		t.Fatalf("stored %d of %d checkpoints", len(p.Checkpoints), workers)
	}
}

func TestAttemptHistory(t *testing.T) {
	root := t.TempDir()
	if err := createStore(root, &proto_project_v1.Project{Id: "test"}); err != nil {
		t.Fatal(err)
	}
	if data, err := Attempts(root); err != nil || string(data) != "[]" {
		t.Fatalf("initial history %s: %v", data, err)
	}

	start := func(id string) *proto_compute_v1.Receipt {
		t.Helper()
		dir := filepath.Join(root, "attempts", id)
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		r := &proto_compute_v1.Receipt{
			State: &proto_compute_v1.AttemptState{
				ProjectId: "test",
				Origin:    &proto_project_v1.Origin{AttemptId: id},
				Status:    proto.String("running"),
			},
		}
		if err := SaveReceipt(dir, r); err != nil {
			t.Fatal(err)
		}
		return r
	}
	first := start("a")
	start("b")
	first.State.Status = proto.String("complete")
	first.CheckpointId = "cp-a"
	dir := filepath.Join(root, "attempts", "a")
	if err := SaveReceipt(dir, first); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "receipt.pb")); !os.IsNotExist(err) {
		t.Fatalf("unexpected standalone receipt: %v", err)
	}

	db, err := openDB(root, "ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var data []byte
	row := db.QueryRow("SELECT receipt FROM attempts WHERE id = ? AND status = ?", "a", "complete")
	if err := row.Scan(&data); err != nil {
		t.Fatal(err)
	}
	var saved proto_compute_v1.Receipt
	if err := proto.Unmarshal(data, &saved); err != nil {
		t.Fatal(err)
	}
	if !proto.Equal(first, &saved) || saved.State.Sequence != 2 {
		t.Fatalf("unexpected receipt: %v", &saved)
	}
	data, err = Attempts(root)
	if err != nil {
		t.Fatal(err)
	}
	var history []struct{ ID, Status string }
	if err := json.Unmarshal(data, &history); err != nil {
		t.Fatal(err)
	}
	if len(history) != 2 || history[0].ID != "a" || history[0].Status != "complete" || history[1].ID != "b" {
		t.Fatalf("expected one row per attempt, most recent update first: %s", data)
	}
}

func TestLoadDoesNotCreateDatabase(t *testing.T) {
	root := t.TempDir()
	if _, err := Load(root); err == nil {
		t.Fatal("loaded missing project")
	}
	if _, err := os.Stat(filepath.Join(root, "project.sqlite")); !os.IsNotExist(err) {
		t.Fatalf("unexpected database: %v", err)
	}
}
