// Package worker runs trusted native commands in a fresh directory per attempt.
// Programs run with the worker's permissions.
package worker

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
)

// Job describes one command after resolving project references on the worker.
type Job struct {
	Argv    []string          `json:"argv"`
	Inputs  map[string]string `json:"inputs"`           // Relative path under inputs/ to source file.
	Outputs []string          `json:"outputs"`          // Relative paths under outputs/.
	Stdout  string            `json:"stdout,omitempty"` // Declared output to capture, or empty for run.log.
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
	names := make([]string, 0, len(j.Inputs))
	for name := range j.Inputs {
		names = append(names, name)
	}
	if err := validatePaths(names); err != nil {
		return fmt.Errorf("inputs: %w", err)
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

func stage(src, dst string) error {
	info, err := regularFile(src)
	if err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dst), 0700); err != nil {
		return err
	}
	// Copy rather than hard-link so a tool changing permissions or writing
	// through an input cannot change the original.
	out, err := create(dst, 0400|info.Mode().Perm()&0100)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	return errors.Join(err, out.Close())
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
	if err := ctx.Err(); err != nil {
		return -1, err
	}
	if err := job.Validate(); err != nil {
		return -1, err
	}
	if err := checkDir(dir); err != nil {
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
	for name, source := range job.Inputs {
		if err := ctx.Err(); err != nil {
			return -1, err
		}
		if err := stage(source, filepath.Join(inputs, name)); err != nil {
			return -1, fmt.Errorf("stage input %q: %w", name, err)
		}
	}
	for _, name := range job.Outputs {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(outputs, name)), 0700); err != nil {
			return -1, err
		}
	}
	cmd := exec.CommandContext(ctx, job.Argv[0], job.Argv[1:]...)
	// Sharing one writer makes os/exec serialize the two streams.
	lines := NewLogWriter(log)
	cmd.Dir, cmd.Stderr, cmd.Stdout = dir, lines, lines
	if job.Stdout != "" {
		out, err := create(filepath.Join(outputs, job.Stdout), 0600)
		if err != nil {
			return -1, err
		}
		defer out.Close()
		cmd.Stdout = out
	}
	err = cmd.Run()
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
