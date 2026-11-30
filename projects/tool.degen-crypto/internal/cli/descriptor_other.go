//go:build !unix

package cli

import "errors"

func readDescriptor(_ int) (string, error) {
	return "", errors.New("seed file descriptors are not supported on this platform")
}
