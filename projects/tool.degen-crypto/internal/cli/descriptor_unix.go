//go:build unix

package cli

import (
	"errors"
	"io"
	"os"
	"syscall"
)

func readDescriptor(n int) (string, error) {
	fd, err := syscall.Dup(n)
	if err != nil {
		return "", errors.New("cannot read seed file descriptor")
	}
	file := os.NewFile(uintptr(fd), "seed")
	defer file.Close()
	data, err := io.ReadAll(file)
	return string(data), err
}
