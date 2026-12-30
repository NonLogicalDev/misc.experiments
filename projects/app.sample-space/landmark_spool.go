package main

import (
	"bufio"
	"encoding/binary"
	"fmt"
	"math"
	"os"

	"sample-space/fingerprint"
)

// spoolLandmarks keeps new scan results out of memory until the catalog's
// transaction consumes them. The scan owns dir and removes it on every exit.
func spoolLandmarks(dir string, landmarks []fingerprint.Landmark) (string, error) {
	f, err := os.CreateTemp(dir, "landmarks-*.bin")
	if err != nil {
		return "", err
	}
	name := f.Name()
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(name)
		}
	}()
	writer := bufio.NewWriterSize(f, 64*1024)
	var record [12]byte
	for _, item := range landmarks {
		if item.Time < 0 || uint64(item.Time) > math.MaxUint32 {
			_ = f.Close()
			return "", fmt.Errorf("landmark time out of range")
		}
		binary.LittleEndian.PutUint64(record[:8], item.Hash)
		binary.LittleEndian.PutUint32(record[8:], uint32(item.Time))
		if _, err = writer.Write(record[:]); err != nil {
			_ = f.Close()
			return "", err
		}
	}
	if err = writer.Flush(); err != nil {
		_ = f.Close()
		return "", err
	}
	if err = f.Close(); err != nil {
		return "", err
	}
	ok = true
	return name, nil
}
