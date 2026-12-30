package store

import (
	"os"
	"sync/atomic"
	"time"
)

// File holds the descriptor and metadata for one version of a registered file.
// A pin and each active request own a reference. Expiry never interrupts a read.
type File struct {
	*os.File
	Info    os.FileInfo
	cache   *Cache
	refs    atomic.Int64
	expires time.Time
	timer   *time.Timer
}

func (f *File) Close() error {
	if f.cache == nil || f.refs.Add(-1) == 0 {
		return f.File.Close()
	}
	return nil
}

func (f *File) unchanged() bool {
	info, err := f.Stat()
	return err == nil && sameSource(f.Info, info)
}

func (f *File) expire() {
	c := f.cache
	c.mu.Lock()
	if c.pinned[f.Name()] != f {
		c.mu.Unlock()
		return
	}
	delete(c.pinned, f.Name())
	f.timer.Stop()
	c.mu.Unlock()
	f.Close()
}

// OpenFile is only for paths explicitly declared in the manifest. Directory
// children must pass OpenChild's descriptor checks on every request.
func (c *Cache) OpenFile(path string) (*File, error) {
	pin := c != nil && c.ttl > 0
	if pin {
		c.mu.Lock()
		f := c.pinned[path]
		if f != nil && time.Now().Before(f.expires) {
			f.refs.Add(1)
			c.mu.Unlock()
			return f, nil
		}
		c.mu.Unlock()
		if f != nil {
			f.expire()
		}
	}
	fd, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	info, err := fd.Stat()
	if err != nil || !info.Mode().IsRegular() {
		fd.Close()
		if err == nil {
			err = os.ErrInvalid
		}
		return nil, err
	}
	f := &File{File: fd, Info: info}
	if pin {
		c.mu.Lock()
		if len(c.pinned) < 64 && c.pinned[path] == nil {
			f.cache = c
			f.refs.Store(2)
			f.expires = time.Now().Add(c.ttl)
			c.pinned[path] = f
			f.timer = time.AfterFunc(c.ttl, f.expire)
		}
		c.mu.Unlock()
	}
	return f, nil
}
