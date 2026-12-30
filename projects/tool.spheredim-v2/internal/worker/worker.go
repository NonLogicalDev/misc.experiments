// Package worker runs trusted native commands in a fresh directory per attempt.
// Programs run with the worker's permissions.
package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.spheredim-v2/gen/spheredim/compute/v1"
)

// Job describes one command after resolving project references on the worker.
type Job struct {
	Argv            []string            `json:"argv"`
	Inputs          map[string]string   `json:"inputs"` // Relative path under inputs/ to source file.
	Resources       map[string]Resource `json:"resources,omitempty"`
	Outputs         []string            `json:"outputs"`                   // Relative paths under outputs/.
	OutputLocations map[string]string   `json:"outputLocations,omitempty"` // Output port to logical location template.
	Stdout          string              `json:"stdout,omitempty"`          // Declared output to capture, or empty for run.log.
}

// Match project.ValidID without bringing the project database into the worker.
var attemptID = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,159}$`)

// ResolveOutputLocations expands the output templates for one attempt without
// changing the job. Receipts and programs use the same resolved locations.
func (j Job) ResolveOutputLocations(id string) map[string]string {
	if len(j.OutputLocations) == 0 {
		return nil
	}
	locations := make(map[string]string, len(j.OutputLocations))
	for port, template := range j.OutputLocations {
		locations[port] = strings.ReplaceAll(template, "{attempt}", id)
	}
	return locations
}

// The program owns placement of logical outputs. Only Outputs are local files.
func (j Job) outputEnv(dir string) ([]string, error) {
	if len(j.OutputLocations) == 0 {
		return nil, nil
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	id := filepath.Base(abs)
	if !attemptID.MatchString(id) {
		return nil, fmt.Errorf("invalid attempt ID %q", id)
	}
	data, err := json.Marshal(j.ResolveOutputLocations(id))
	if err != nil {
		return nil, err
	}
	return []string{"SPHEREDIM_ATTEMPT_ID=" + id, "SPHEREDIM_OUTPUT_LOCATIONS=" + string(data)}, nil
}

func validatePaths(names []string) error {
	seen := make(map[string]bool, len(names))
	for _, name := range names {
		if name == "." || !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00") {
			return fmt.Errorf("expected a relative file path, got %q", name)
		}
		// Port names must also work on case-insensitive workers.
		key := strings.ToLower(name)
		if seen[key] {
			return fmt.Errorf("duplicate path %q", name)
		}
		seen[key] = true
	}
	for name := range seen {
		for parent := path.Dir(name); parent != "."; parent = path.Dir(parent) {
			if seen[parent] {
				return fmt.Errorf("file used as directory: %q", parent)
			}
		}
	}
	return nil
}

func (j Job) Validate() error {
	if len(j.Argv) == 0 || j.Argv[0] == "" {
		return errors.New("missing executable")
	}
	names := make([]string, 0, len(j.Inputs)+len(j.Resources))
	for name := range j.Inputs {
		names = append(names, name)
	}
	for name := range j.Resources {
		names = append(names, name)
	}
	if err := validatePaths(names); err != nil {
		return fmt.Errorf("inputs: %w", err)
	}
	if err := j.validateResources(); err != nil {
		return err
	}
	if err := validatePaths(j.Outputs); err != nil {
		return fmt.Errorf("outputs: %w", err)
	}
	if j.Stdout != "" {
		for _, name := range j.Outputs {
			if name == j.Stdout {
				return nil
			}
		}
		return fmt.Errorf("undeclared stdout output %q", j.Stdout)
	}
	return nil
}

func checkDir(dir string) error {
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("expected a directory: %q", dir)
	}
	return nil
}

func regularFile(name string) (fs.FileInfo, error) {
	info, err := os.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("expected a regular file: %q", name)
	}
	return info, nil
}

func create(name string, mode fs.FileMode) (*os.File, error) {
	return os.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
}

func stage(in io.Reader, dst string, mode fs.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0700); err != nil {
		return err
	}
	// Copy rather than hard-link so a tool changing permissions or writing
	// through an input cannot change the original.
	out, err := create(dst, mode)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if err = errors.Join(err, out.Close()); err != nil {
		return errors.Join(err, os.Remove(dst))
	}
	return nil
}

func verifyOutput(root, name string) error {
	// A command may have replaced a prepared directory with a symlink.
	for _, part := range strings.Split(name, "/") {
		if err := checkDir(root); err != nil {
			return err
		}
		root = filepath.Join(root, part)
	}
	_, err := regularFile(root)
	return err
}

// Run stages the job and streams the command's output to disk. The caller
// supplies a fresh, existing attempt directory. A tool failure returns its
// nonzero exit code and nil. A worker failure returns -1 and a diagnostic.
func Run(ctx context.Context, job Job, dir string) (int, error) {
	return RunWithProgress(ctx, job, dir, nil)
}

// RunWithProgress invokes report serially for each changed progress sample,
// including the last sample when the command exits. Reporting is optional.
func RunWithProgress(ctx context.Context, job Job, dir string, report func(*proto_compute_v1.Progress)) (int, error) {
	if err := ctx.Err(); err != nil {
		return -1, err
	}
	if err := job.Validate(); err != nil {
		return -1, err
	}
	if err := checkDir(dir); err != nil {
		return -1, err
	}
	progress, err := filepath.Abs(filepath.Join(dir, "progress.json"))
	if err != nil {
		return -1, err
	}
	env, err := job.outputEnv(dir)
	if err != nil {
		return -1, err
	}
	log, err := create(filepath.Join(dir, "run.log"), 0600)
	if err != nil {
		return -1, err
	}
	defer log.Close()
	inputs, outputs := filepath.Join(dir, "inputs"), filepath.Join(dir, "outputs")
	for _, subdir := range []string{inputs, outputs, filepath.Join(dir, "scratch")} {
		if err := os.Mkdir(subdir, 0700); err != nil {
			return -1, err
		}
	}
	argv, err := job.prepareInputs(ctx, inputs)
	if err != nil {
		return -1, err
	}
	for _, name := range job.Outputs {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(outputs, name)), 0700); err != nil {
			return -1, err
		}
	}
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	// Sharing one writer makes os/exec serialize the two streams.
	lines := NewLogWriter(log)
	cmd.Dir, cmd.Stderr, cmd.Stdout = dir, lines, lines
	cmd.Env = append(cmd.Environ(), env...)
	cmd.Env = append(cmd.Env, "SPHEREDIM_PROGRESS_FILE="+progress)
	if job.Stdout != "" {
		out, err := create(filepath.Join(outputs, job.Stdout), 0600)
		if err != nil {
			return -1, err
		}
		defer out.Close()
		cmd.Stdout = out
	}
	err = runCommand(cmd, progress, report)
	if finishErr := lines.finish(); finishErr != nil {
		return -1, errors.Join(err, finishErr)
	}
	if err != nil {
		if ctx.Err() != nil {
			return -1, ctx.Err()
		}
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() > 0 {
			return exit.ExitCode(), nil
		}
		return -1, err
	}
	for _, name := range job.Outputs {
		if err := verifyOutput(outputs, name); err != nil {
			return -1, fmt.Errorf("verify output %q: %w", name, err)
		}
	}
	return 0, nil
}
