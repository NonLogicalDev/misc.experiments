package project

import (
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"

	"google.golang.org/protobuf/proto"
	_ "modernc.org/sqlite"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/project/v1"
)

// Store complete protobuf messages so extensions survive even when their
// plugins are absent. Only the history fields needed for queries are repeated.
const schema = `
CREATE TABLE project (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    manifest BLOB NOT NULL
);
CREATE TABLE attempts (
    id TEXT PRIMARY KEY NOT NULL,
    status TEXT NOT NULL,
    observed_ns INTEGER NOT NULL,
    receipt BLOB NOT NULL
);
CREATE INDEX attempts_recent ON attempts(observed_ns DESC, id DESC);
CREATE INDEX attempts_status ON attempts(status, observed_ns DESC, id DESC);
`

var binaryProto = proto.MarshalOptions{Deterministic: true}

// Only initialization uses mode=rwc. Reads must never create an empty project.
// An immediate write transaction takes the writer lock before reading a manifest.
func openDB(root, mode string) (*sql.DB, error) {
	path, err := filepath.Abs(filepath.Join(root, "project.sqlite"))
	if err != nil {
		return nil, err
	}
	uri := url.URL{
		Scheme:   "file",
		Path:     filepath.ToSlash(path),
		RawQuery: "mode=" + mode + "&_pragma=busy_timeout(5000)&_txlock=immediate",
	}
	return sql.Open("sqlite", uri.String())
}

func createStore(root string, p *proto_project_v1.Project) error {
	data, err := binaryProto.Marshal(p)
	if err != nil {
		return err
	}
	db, err := openDB(root, "rwc")
	if err != nil {
		return err
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(schema); err != nil {
		return err
	}
	if _, err := tx.Exec("INSERT INTO project(id, manifest) VALUES (1, ?)", data); err != nil {
		return err
	}
	return tx.Commit()
}

type manifestReader interface {
	QueryRow(string, ...any) *sql.Row
}

func readProject(db manifestReader) (*proto_project_v1.Project, error) {
	var data []byte
	if err := db.QueryRow("SELECT manifest FROM project WHERE id = 1").Scan(&data); err != nil {
		return nil, fmt.Errorf("read project manifest: %w", err)
	}
	p := new(proto_project_v1.Project)
	if err := proto.Unmarshal(data, p); err != nil {
		return nil, err
	}
	if !ValidID(p.Id) {
		return nil, errors.New("missing or invalid project ID")
	}
	return p, nil
}

func Load(root string) (*proto_project_v1.Project, error) {
	db, err := openDB(root, "ro")
	if err != nil {
		return nil, err
	}
	defer db.Close()
	return readProject(db)
}

// ComposeCheckpoint resolves inputs against the same manifest revision that
// receives the checkpoint. The callback must only read project metadata.
func ComposeCheckpoint(root string, bind func(*proto_project_v1.Project) (*proto_project_v1.Checkpoint, error)) (*proto_project_v1.Checkpoint, error) {
	var checkpoint *proto_project_v1.Checkpoint
	err := updateManifest(root, func(p *proto_project_v1.Project) error {
		c, err := bind(p)
		if err != nil {
			return err
		}
		p.Checkpoints = append(p.Checkpoints, c)
		checkpoint = c
		return nil
	})
	if err != nil {
		return nil, err
	}
	return checkpoint, nil
}

// Publish serializes only the manifest update. Workers prepare media outside
// this transaction so concurrent completions keep one another's checkpoints.
func Publish(root string, cp *proto_project_v1.Checkpoint, assets []*proto_project_v1.Artifact) error {
	return updateManifest(root, func(p *proto_project_v1.Project) error {
		p.Artifacts = append(p.Artifacts, assets...)
		p.Checkpoints = append(p.Checkpoints, cp)
		return nil
	})
}

func updateManifest(root string, edit func(*proto_project_v1.Project) error) error {
	return editManifest(root, func(_ *sql.Tx, p *proto_project_v1.Project) error { return edit(p) })
}

func editManifest(root string, edit func(*sql.Tx, *proto_project_v1.Project) error) error {
	db, err := openDB(root, "rw")
	if err != nil {
		return err
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	p, err := readProject(tx)
	if err != nil {
		return err
	}
	if err := edit(tx, p); err != nil {
		return err
	}
	if err := Validate(p); err != nil {
		return err
	}
	data, err := binaryProto.Marshal(p)
	if err != nil {
		return err
	}
	if _, err := tx.Exec("UPDATE project SET manifest = ? WHERE id = 1", data); err != nil {
		return err
	}
	return tx.Commit()
}
