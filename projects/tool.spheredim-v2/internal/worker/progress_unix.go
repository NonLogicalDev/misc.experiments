//go:build unix

package worker

import "syscall"

// A concurrent replacement with a pipe must never stall the worker.
const progressOpenFlags = syscall.O_NONBLOCK | syscall.O_NOFOLLOW
