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

	// Serialize new consumers with expiration, including plans resolved before it.
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if r.State.GetStatus() == "running" && len(r.Inputs) > 0 {
		p, err := readProject(tx)
		if err != nil {
			return err
		}
		index := artifactIndex(p)
		for _, id := range r.Inputs {
			if a := index[id]; a != nil {
				if err := available(a); err != nil {
					return err
				}
			}
		}
	}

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
	if _, err = tx.Exec(upsert, id, r.State.GetStatus(), observed, data); err != nil {
		return err
	}
	return tx.Commit()
}

// The viewer gets a compact projection. Keep the protobuf for other clients.
func Summary(r *proto_compute_v1.Receipt) map[string]any {
	s := r.GetState()
	ref := s.GetOrigin()
	summary := map[string]any{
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
	if s.StartedAt != nil {
		summary["started_at"] = s.StartedAt.AsTime()
	}
	if len(r.OutputLocations) != 0 {
		summary["output_locations"] = r.OutputLocations
	}
	return summary
}

func Attempts(root string) ([]byte, error) {
	receipts, err := Receipts(root)
	if err != nil {
		return nil, err
	}
	history := make([]map[string]any, 0, len(receipts))
	for _, rec := range receipts {
		history = append(history, Summary(rec))
	}
	return json.Marshal(history)
}

// Receipts lists persisted attempts in the same order as Activity.
func Receipts(root string) ([]*proto_compute_v1.Receipt, error) {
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
	var history []*proto_compute_v1.Receipt
	for rows.Next() {
		var data []byte
		if err := rows.Scan(&data); err != nil {
			return nil, err
		}
		var rec proto_compute_v1.Receipt
		if err := proto.Unmarshal(data, &rec); err != nil {
			return nil, err
		}
		history = append(history, &rec)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return history, nil
}

// Attempt returns one persisted receipt, including the exact inputs consumed
// by the run. Later graph revisions may point at different artifacts.
func Attempt(root, id string) (*proto_compute_v1.Receipt, error) {
	db, err := openDB(root, "ro")
	if err != nil {
		return nil, err
	}
	defer db.Close()
	var data []byte
	if err := db.QueryRow("SELECT receipt FROM attempts WHERE id = ?", id).Scan(&data); err != nil {
		return nil, err
	}
	var rec proto_compute_v1.Receipt
	if err := proto.Unmarshal(data, &rec); err != nil {
		return nil, err
	}
	return &rec, nil
}
