package store

import (
	"archive/zip"
	"bufio"
	"context"
	"io"
	"sync"
)

// archive/zip makes many small sequential reads for the directory and DEFLATE
// stream. Batch them on network mounts. Each request owns one read buffer.
func OpenZip(ctx context.Context, source io.ReaderAt, size int64) (*zip.Reader, error) {
	section := io.NewSectionReader(source, 0, size)
	return zip.NewReader(&zipSource{
		ctx: ctx, section: section, reader: bufio.NewReaderSize(section, 512<<10),
	}, size)
}

type zipSource struct {
	mu      sync.Mutex
	ctx     context.Context
	section *io.SectionReader
	reader  *bufio.Reader
	next    int64
}

func (s *zipSource) ReadAt(p []byte, offset int64) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ctx.Err(); err != nil {
		return 0, err
	}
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
