package project

import (
	"encoding/json"
	"fmt"
	"path/filepath"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
)

func LogPath(root, id string) (string, error) {
	if !ValidID(id) {
		return "", fmt.Errorf("invalid attempt ID")
	}
	return resolve(root, "attempts/"+id+"/run.log")
}

func SaveReceipt(dir string, r *proto_compute_v1.Receipt) error {
	dir = filepath.Clean(dir)
	id := r.GetState().GetOrigin().GetAttemptId()
	attempts := filepath.Dir(dir)
	if !ValidID(id) || filepath.Base(dir) != id || filepath.Base(attempts) != "attempts" {
		return fmt.Errorf("attempt %q does not match directory %s", id, dir)
	}
	db, err := openDB(filepath.Dir(attempts), "rw")
	if err != nil {
		return err
	}
	defer db.Close()

	r.State.Sequence++
	r.State.ObservedAt = timestamppb.Now()
	data, err := binaryProto.Marshal(r)
	if err != nil {
		return err
	}
	const upsert = `
		INSERT INTO attempts(id, status, observed_ns, receipt)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			status = excluded.status,
			observed_ns = excluded.observed_ns,
			receipt = excluded.receipt`
	observed := r.State.ObservedAt.AsTime().UnixNano()
	_, err = db.Exec(upsert, id, r.State.GetStatus(), observed, data)
	return err
}

// The viewer gets a compact projection. Keep the protobuf for other clients.
func Summary(r *proto_compute_v1.Receipt) map[string]any {
	s := r.GetState()
	ref := s.GetOrigin()
	return map[string]any{
		"id":            ref.GetAttemptId(),
		"node_id":       ref.GetNodeId(),
		"graph_id":      ref.GetGraph().GetId(),
		"revision":      ref.GetGraph().GetRevision(),
		"status":        s.GetStatus(),
		"phase":         s.GetPhase(),
		"progress":      s.GetProgress(),
		"inputs":        r.Inputs,
		"outputs":       s.GetOutputs(),
		"exit_code":     r.ExitCode,
		"error":         r.Error,
		"checkpoint_id": r.CheckpointId,
		"worker":        s.GetWorkerId(),
		"updated_at":    s.GetObservedAt().AsTime(),
	}
}

func Attempts(root string) ([]byte, error) {
	db, err := openDB(root, "ro")
	if err != nil {
		return nil, err
	}
	defer db.Close()
	rows, err := db.Query("SELECT receipt FROM attempts ORDER BY observed_ns DESC, id DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	history := []map[string]any{}
	for rows.Next() {
		var data []byte
		if err := rows.Scan(&data); err != nil {
			return nil, err
		}
		var rec proto_compute_v1.Receipt
		if err := proto.Unmarshal(data, &rec); err != nil {
			return nil, err
		}
		history = append(history, Summary(&rec))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return json.Marshal(history)
}
