// Command spheredim-worker accepts a single trusted job on stdin.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/signal"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/internal/worker"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: spheredim-worker ATTEMPT_DIR < job.json")
		os.Exit(2)
	}
	var job worker.Job
	decoder := json.NewDecoder(os.Stdin)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&job); err != nil {
		fmt.Fprintln(os.Stderr, "read job:", err)
		os.Exit(2)
	}
	if decoder.Decode(new(any)) != io.EOF {
		fmt.Fprintln(os.Stderr, "expected exactly one job")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	code, err := worker.Run(ctx, job, os.Args[1])
	stop()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	os.Exit(code)
}
