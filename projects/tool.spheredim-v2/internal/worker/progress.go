package worker

import (
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"

	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
)

func runCommand(cmd *exec.Cmd, path string, report func(*proto_compute_v1.Progress)) error {
	if report == nil {
		return cmd.Run()
	}
	var last *proto_compute_v1.Progress
	sample := func() {
		if p := readProgress(path); p != nil && !proto.Equal(p, last) {
			last = proto.CloneOf(p)
			report(p)
		}
	}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	done := make(chan error, 1)
	go func() { done <- cmd.Run() }()
	for {
		select {
		case <-ticker.C:
			sample()
		case err := <-done:
			sample()
			return err
		}
	}
}

// A command may be midway through replacing its progress file. A missing,
// partial or malformed sample never changes the result of the command.
func readProgress(path string) *proto_compute_v1.Progress {
	const limit = 4096
	info, err := regularFile(path)
	if err != nil || info.Size() == 0 || info.Size() > limit {
		return nil
	}
	f, err := os.OpenFile(path, os.O_RDONLY|progressOpenFlags, 0)
	if err != nil {
		return nil
	}
	defer f.Close()
	if current, err := f.Stat(); err != nil || !os.SameFile(current, info) || !current.Mode().IsRegular() {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	p := new(proto_compute_v1.Progress)
	if err != nil || len(data) > limit || protojson.Unmarshal(data, p) != nil {
		return nil
	}
	if p.Total != nil && (*p.Total == 0 || p.Done > *p.Total) {
		return nil
	}
	if p.Done == 0 && p.Total == nil && strings.TrimSpace(p.Unit) == "" {
		// Proto3 cannot distinguish an explicit zero counter from {}.
		var fields struct{ Done *json.RawMessage }
		if json.Unmarshal(data, &fields) != nil || fields.Done == nil {
			return nil
		}
	}
	return p
}
