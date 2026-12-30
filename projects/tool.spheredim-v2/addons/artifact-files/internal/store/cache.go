package store

import (
	"container/list"
	"os"
	"sync"
)

// MemberCache keeps verified DEFLATE data in the file server process. A first
// pass through a capture records names only, so it doesn't fill RAM with frames.
type MemberCache struct {
	mu     sync.Mutex
	recent list.List
	items  map[memberKey]*list.Element
	bytes  int
}

type memberKey struct{ path, name string }
type member struct {
	key    memberKey
	source os.FileInfo
	data   []byte
}

const (
	maxCacheBytes   = 128 << 20
	maxCacheEntries = 4096
)

func (c *MemberCache) remove(e *list.Element) {
	m := c.recent.Remove(e).(*member)
	delete(c.items, m.key)
	c.bytes -= len(m.data)
}

// A replacement can have the same size and timestamp as its predecessor.
func (c *MemberCache) lookup(key memberKey, info os.FileInfo) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e := c.items[key]; e != nil {
		m := e.Value.(*member)
		if sameSource(m.source, info) {
			c.recent.MoveToFront(e)
			return m.data
		}
		c.remove(e)
	}
	return nil
}

func sameSource(a, b os.FileInfo) bool {
	return os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

func (c *MemberCache) record(key memberKey, info os.FileInfo, data []byte) {
	if len(key.name) > 4096 || len(data) > maxCacheBytes {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.items == nil {
		c.items = make(map[memberKey]*list.Element)
	}
	m := &member{key: key, source: info}
	if e := c.items[key]; e != nil {
		if sameSource(e.Value.(*member).source, info) {
			m.data = data
		}
		c.remove(e)
	}
	c.items[key] = c.recent.PushFront(m)
	c.bytes += len(m.data)
	for c.bytes > maxCacheBytes || len(c.items) > maxCacheEntries {
		c.remove(c.recent.Back())
	}
}
