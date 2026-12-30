package store

import (
	"bytes"
	"container/list"
	"io"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

// Cache shares a single LRU budget between source blocks and verified ZIP
// members. A nonempty member name distinguishes a decoded member from a block.
type Cache struct {
	mu      sync.Mutex
	recent  list.List
	items   map[cacheKey]*list.Element
	ttl     time.Duration
	pinned  map[string]*File
	loading map[cacheKey]chan struct{}
	bytes   uint64
	limit   uint64
	source  atomic.Uint64
	hits    atomic.Uint64
}

type cacheKey struct {
	path, member string
	offset       int64
}

type entry struct {
	key    cacheKey
	source os.FileInfo
	data   []byte
}

const blockSize = 256 << 10

func NewCache(limit uint64, ttl time.Duration) *Cache {
	if limit == 0 {
		return nil
	}
	return &Cache{
		limit: limit, ttl: ttl, pinned: make(map[string]*File),
		items: make(map[cacheKey]*list.Element), loading: make(map[cacheKey]chan struct{}),
	}
}

func (c *Cache) Usage() (limit, used uint64) {
	if c == nil {
		return 0, 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.limit, c.bytes
}

func (c *Cache) ReadStats() (sourceBytes, hitBytes uint64) {
	if c == nil {
		return 0, 0
	}
	return c.source.Load(), c.hits.Load()
}

func (c *Cache) remove(e *list.Element) {
	m := c.recent.Remove(e).(*entry)
	delete(c.items, m.key)
	c.bytes -= uint64(len(m.data))
}

func sameSource(a, b os.FileInfo) bool {
	return os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

// The caller holds mu. A replacement can have the same size and timestamp.
func (c *Cache) lookup(key cacheKey, info os.FileInfo) []byte {
	if e := c.items[key]; e != nil {
		m := e.Value.(*entry)
		if sameSource(m.source, info) {
			c.recent.MoveToFront(e)
			return m.data
		}
		c.remove(e)
	}
	return nil
}

func (c *Cache) record(key cacheKey, info os.FileInfo, data []byte) {
	if len(key.member) > 4096 || uint64(len(data)) > c.limit {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	// Admit file blocks immediately. A first pass over a compressed capture
	// records only member names so the expanded frames don't displace the file.
	e := c.items[key]
	if key.member != "" && (e == nil || !sameSource(e.Value.(*entry).source, info)) {
		data = nil
	}
	if e != nil {
		c.remove(e)
	}
	c.items[key] = c.recent.PushFront(&entry{key, info, data})
	c.bytes += uint64(len(data))
	// Bound metadata too, including name-only entries and very small files.
	for c.bytes > c.limit || uint64(len(c.items)) > 4096+c.limit/blockSize {
		c.remove(c.recent.Back())
	}
}

type memberHit struct {
	*bytes.Reader
	cache *Cache
}

func (r memberHit) ReadAt(p []byte, off int64) (int, error) {
	n, err := r.Reader.ReadAt(p, off)
	r.cache.hits.Add(uint64(n))
	return n, err
}

func (c *Cache) member(key cacheKey, info os.FileInfo) *io.SectionReader {
	c.mu.Lock()
	defer c.mu.Unlock()
	if data := c.lookup(key, info); data != nil {
		return io.NewSectionReader(memberHit{bytes.NewReader(data), c}, 0, int64(len(data)))
	}
	return nil
}

type fileReader struct {
	cache *Cache
	file  *File
}

func (c *Cache) ReaderAt(file *File) io.ReaderAt {
	if c == nil {
		return file
	}
	return &fileReader{c, file}
}

func (r *fileReader) read(p []byte, offset int64) (int, error) {
	n, err := r.file.ReadAt(p, offset)
	r.cache.source.Add(uint64(n))
	// A pinned descriptor survives rename. Check for in-place writes after
	// each miss, before exposing or caching any bytes from the new version.
	if r.file.cache != nil && !r.file.unchanged() {
		r.file.expire()
		return 0, os.ErrInvalid
	}
	return n, err
}

func (r *fileReader) ReadAt(p []byte, off int64) (int, error) {
	if off < 0 {
		return 0, os.ErrInvalid
	}
	// Don't split a large read into hundreds of calls for a tiny budget.
	if uint64(len(p)) > r.cache.limit && r.cache.limit < blockSize {
		return r.read(p, off)
	}
	width := int64(min(blockSize, r.cache.limit))
	n := 0
	for n < len(p) {
		if off >= r.file.Info.Size() {
			return n, io.EOF
		}
		start := off - off%width
		data, hit, err := r.block(start, min(width, r.file.Info.Size()-start))
		if err != nil {
			return n, err
		}
		used := copy(p[n:], data[off-start:])
		if hit {
			r.cache.hits.Add(uint64(used))
		}
		n += used
		off += int64(used)
	}
	return n, nil
}

// Wait for a simultaneous miss on the same block. Never hold mu during I/O.
func (r *fileReader) block(start, size int64) ([]byte, bool, error) {
	c := r.cache
	key := cacheKey{path: r.file.Name(), offset: start}
	c.mu.Lock()
	for {
		if data := c.lookup(key, r.file.Info); data != nil {
			c.mu.Unlock()
			return data, true, nil
		}
		wait := c.loading[key]
		if wait == nil {
			break
		}
		c.mu.Unlock()
		<-wait
		c.mu.Lock()
	}
	done := make(chan struct{})
	c.loading[key] = done
	c.mu.Unlock()

	data := make([]byte, size)
	_, err := r.read(data, start)
	if err == nil {
		c.record(key, r.file.Info, data)
	}
	c.mu.Lock()
	delete(c.loading, key)
	close(done)
	c.mu.Unlock()
	return data, false, err
}
