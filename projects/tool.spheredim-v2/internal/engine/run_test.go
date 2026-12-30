package engine

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/project"
)

func TestRunTerminalLog(t *testing.T) {
	for _, status := range []string{"complete", "failed", "canceled"} {
		t.Run(status, func(t *testing.T) {
			root := filepath.Join(t.TempDir(), "walk")
			if err := project.Init("../../examples/walk", root); err != nil {
				t.Fatal(err)
			}
			plan, err := Resolve(root, "compare")
			if err != nil {
				t.Fatal(err)
			}
			plan.Tools = nil
			plan.Job.Argv = []string{"sh", "-c", "printf progress >&2; printf '{}'"}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			switch status {
			case "failed":
				plan.Job.Argv[2] += "; exit 17"
			case "canceled":
				cancel()
			}
			rec, err := plan.Run(ctx)
			if rec == nil || rec.State.GetStatus() != status || (err == nil) != (status == "complete") {
				t.Fatalf("unexpected receipt %v, error %v", rec, err)
			}
			path, err := project.LogPath(root, rec.State.Origin.AttemptId)
			if err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			log := strings.TrimSuffix(string(data), "\n")
			if status != "canceled" {
				line, rest, ok := strings.Cut(log, "\n")
				if !ok || !strings.HasSuffix(line, "Z progress") {
					t.Fatalf("missing progress line in %q", log)
				}
				log = rest
			}
			stamp, message, _ := strings.Cut(log, " ")
			if _, err := time.Parse("2006-01-02T15:04:05.000Z", stamp); err != nil ||
				!strings.HasPrefix(message, "["+status+"] compare · ") || strings.Contains(message, "\n") {
				t.Fatalf("unexpected terminal record %q", log)
			}
		})
	}
}

func TestPlanAndPublicationTypes(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	plan, err := Resolve(root, "compare")
	if err != nil {
		t.Fatal(err)
	}
	if plan.Inputs["scores"].MediaType != "application/json" ||
		plan.Inputs["program"].MediaType != "text/plain" ||
		plan.OutputTypes["comparison"].MediaType != "application/json" {
		t.Fatalf("unexpected inferred types: %v, %v", plan.Inputs, plan.OutputTypes)
	}
	plan.Tools = nil
	plan.Job.Argv = []string{"sh", "-c", "printf '[]'"}
	contentType := "application/vnd.example.report+json"
	output := plan.node.Outputs["comparison"]
	output.ContentType = &contentType
	output.MemberMediaTypes = []string{"application/json", "image/png"}
	rec, err := plan.Run(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	p, err := project.Load(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range p.Artifacts {
		if a.Id == rec.State.Outputs["comparison"] {
			if a.MediaType != output.MediaType || a.GetContentType() != contentType ||
				!slices.Equal(a.MemberMediaTypes, output.MemberMediaTypes) {
				t.Fatalf("published artifact types: %v", a)
			}
			return
		}
	}
	t.Fatal("missing published artifact")
}

func TestJobProgressDuringExecution(t *testing.T) {
	root := filepath.Join(t.TempDir(), "walk")
	if err := project.Init("../../examples/walk", root); err != nil {
		t.Fatal(err)
	}
	plan, err := Resolve(root, "compare")
	if err != nil {
		t.Fatal(err)
	}
	plan.Tools = nil
	resume := filepath.Join(root, "resume")
	plan.Job.Argv = []string{"sh", "-ec", `
		printf '{"done":3,"total":7,"unit":"images"}' > "$SPHEREDIM_PROGRESS_FILE"
		while [ ! -f "$1" ]; do sleep 0.05; done
		printf '{"done":7,"total":7,"unit":"images"}' > "$SPHEREDIM_PROGRESS_FILE"
		printf '{}'
	`, "compare", resume}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	finished := make(chan error, 1)
	go func() { _, err := plan.Run(ctx); finished <- err }()
	var start time.Time
	for {
		select {
		case err := <-finished:
			t.Fatalf("command exited before release: %v", err)
		case <-ctx.Done():
			t.Fatal("no live progress")
		case <-time.After(50 * time.Millisecond):
		}
		attempts, err := project.Receipts(root)
		if err != nil {
			t.Fatal(err)
		}
		if len(attempts) == 0 {
			continue
		}
		current := attempts[0].State
		if current.GetProgress().GetDone() != 3 {
			continue
		}
		if current.GetStatus() != "running" || current.GetStartedAt() == nil || current.Progress.GetTotal() != 7 || current.Progress.Unit != "images" {
			t.Fatal(current)
		}
		start = current.StartedAt.AsTime()
		if !start.Before(current.ObservedAt.AsTime()) {
			t.Fatal("progress obscured the attempt start")
		}
		break
	}
	if err := os.WriteFile(resume, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := <-finished; err != nil {
		t.Fatal(err)
	}
	attempts, err := project.Receipts(root)
	if err != nil || len(attempts) != 1 {
		t.Fatalf("final history: %v %v", attempts, err)
	}
	state := attempts[0].State
	if state.GetStatus() != "complete" || !state.GetStartedAt().AsTime().Equal(start) || state.GetProgress().GetDone() != 7 {
		t.Fatal(state)
	}
}
