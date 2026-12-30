package worker

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
)

func TestProgressFileWithoutCallback(t *testing.T) {
	t.Chdir(t.TempDir())
	t.Setenv("SPHEREDIM_PROGRESS_FILE", "inherited")
	if err := os.Mkdir("attempt", 0700); err != nil {
		t.Fatal(err)
	}
	const sample = `{"done":3}`
	job := Job{Argv: tool("progress", sample), Stdout: "result", Outputs: []string{"result"}}
	if code, err := Run(t.Context(), job, "attempt"); code != 0 || err != nil {
		t.Fatalf("exit %d: %v", code, err)
	}
	checkContents(t, "attempt/progress.json", sample)
	checkContents(t, "attempt/outputs/result", "data")
	checkRunLog(t, "attempt", "log")
}

func TestLiveProgress(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	dir := t.TempDir()
	job := Job{Argv: tool("progress", `{"total":50,"unit":"images"}`, `{"done":"49","total":"50","unit":"images"}`)}
	var samples []*proto_compute_v1.Progress
	code, err := RunWithProgress(ctx, job, dir, func(p *proto_compute_v1.Progress) {
		samples = append(samples, p)
		if len(samples) == 1 {
			if err := os.WriteFile(filepath.Join(dir, "scratch/continue"), nil, 0600); err != nil {
				t.Error(err)
			}
		}
	})
	if code != 17 || err != nil || len(samples) != 2 || samples[0].Done != 0 || samples[0].GetTotal() != 50 || samples[0].Unit != "images" || samples[1].Done != 49 {
		t.Fatalf("exit %d: %v, progress %v", code, err, samples)
	}
}

func TestProgressSamples(t *testing.T) {
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	for _, data := range []string{"", "directory", `{}`, `{"total":0}`, `{"done":-1}`, `{"done":2,"total":1}`, `{"done":`, `{"done":null}`, `{"other":1}`, `{"done":1}` + strings.Repeat(" ", 4096)} {
		job := Job{Argv: tool("progress", data)}
		code, err := RunWithProgress(t.Context(), job, t.TempDir(), func(p *proto_compute_v1.Progress) { t.Errorf("reported invalid sample %v", p) })
		if code != 0 || err != nil {
			t.Fatalf("exit %d: %v", code, err)
		}
	}
	for _, data := range []string{`{"done":0}`, `{"unit":"images"}`, `{"done":7}`} {
		var samples []*proto_compute_v1.Progress
		code, err := RunWithProgress(t.Context(), Job{Argv: tool("progress", data)}, t.TempDir(), func(p *proto_compute_v1.Progress) { samples = append(samples, p) })
		if code != 0 || err != nil || len(samples) != 1 || samples[0].Total != nil {
			t.Fatalf("counter %q: exit %d: %v, progress %v", data, code, err, samples)
		}
	}
}
