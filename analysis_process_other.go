//go:build !darwin && !linux && !freebsd && !openbsd && !netbsd && !dragonfly

package main

import "os/exec"

// CommandContext's default cancels the direct process on other platforms.
func configureAnalysisProcess(cmd *exec.Cmd) {}
