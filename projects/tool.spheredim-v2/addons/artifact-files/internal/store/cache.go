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
	bytes  uint64
	limit  uint64
}

type memberKey struct{ path, name string }
type member struct {
	key    memberKey
	source os.FileInfo
	data   []byte
}

const maxCacheEntries = 4096

func NewMemberCache(limit uint64) *MemberCache {
	if limit == 0 {
		return nil
	}
	return &MemberCache{limit: limit, items: make(map[memberKey]*list.Element)}
}

func (c *MemberCache) Usage() (limit, used uint64) {
	if c == nil {
		return 0, 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.limit, c.bytes
}

func (c *MemberCache) remove(e *list.Element) {
	m := c.recent.Remove(e).(*member)
	delete(c.items, m.key)
	c.bytes -= uint64(len(m.data))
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
	if len(key.name) > 4096 || uint64(len(data)) > c.limit {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	m := &member{key: key, source: info}
	if e := c.items[key]; e != nil {
		if sameSource(e.Value.(*member).source, info) {
			m.data = data
		}
		c.remove(e)
	}
	c.items[key] = c.recent.PushFront(m)
	c.bytes += uint64(len(m.data))
	for c.bytes > c.limit || len(c.items) > maxCacheEntries {
		c.remove(c.recent.Back())
	}
}
