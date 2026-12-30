package store

import (
	"archive/zip"
	"bufio"
	"context"
	"io"
	"sync"
)

// Use the source cache for small archive reads. With caching off, keep one
// sequential read buffer per request to avoid a NAS round trip per record.
func (m Members) OpenZip(ctx context.Context, source io.ReaderAt, size int64) (*zip.Reader, error) {
	section := io.NewSectionReader(source, 0, size)
	z := &zipSource{ctx: ctx, section: section}
	if m.Cache == nil || m.Cache.limit < 4096 {
		z.reader = bufio.NewReaderSize(section, 512<<10)
	}
	return zip.NewReader(z, size)
}

type zipSource struct {
	mu      sync.Mutex
	ctx     context.Context
	section *io.SectionReader
	reader  *bufio.Reader
	next    int64
}

func (s *zipSource) ReadAt(p []byte, offset int64) (int, error) {
	if err := s.ctx.Err(); err != nil {
		return 0, err
	}
	if s.reader == nil {
		return s.section.ReadAt(p, offset)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if offset != s.next {
		if _, err := s.section.Seek(offset, io.SeekStart); err != nil {
			return 0, err
		}
		s.reader.Reset(s.section)
	}
	n, err := io.ReadFull(s.reader, p)
	s.next = offset + int64(n)
	if err == io.ErrUnexpectedEOF {
		err = io.EOF
	}
	return n, err
}
