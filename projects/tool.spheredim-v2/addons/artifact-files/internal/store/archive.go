package store

import (
	"archive/zip"
	"bytes"
	"context"
	"hash/crc32"
	"io"
	"os"
	"strings"
)

// A compressed member must fit in one buffer so we can verify it before
// sending any bytes, even for a range request. Stored members use no buffer.
type Members struct {
	Cache    *MemberCache
	MaxBytes uint64
}

var inflateSlots = make(chan struct{}, 2)

func (m Members) Readable(f *zip.File, storedOnly bool) bool {
	const encrypted = 1<<0 | 1<<6 | 1<<13 // Encrypted data, strong encryption or masked headers.
	if !ValidPath(f.Name) || strings.Contains(f.Name, ":") || !f.Mode().IsRegular() || f.Flags&encrypted != 0 {
		return false
	}
	if f.Method == zip.Store {
		return f.CompressedSize64 == f.UncompressedSize64
	}
	return !storedOnly && f.Method == zip.Deflate && f.CompressedSize64 > 0 &&
		f.CompressedSize64 <= m.MaxBytes && f.UncompressedSize64 <= m.MaxBytes
}

type SectionOptions struct {
	StoredOnly   bool // USDZ requires uncompressed members.
	MetadataOnly bool // Size and HTTP HEAD need no read of compressed bytes.
}

type Reader struct {
	*io.SectionReader
	inflated bool
	CacheHit bool
}

func (r *Reader) Close() error {
	if r.inflated {
		r.SectionReader = nil
		r.inflated = false
		<-inflateSlots
	}
	return nil
}

// A member name is an opaque identifier. Never extract it into the filesystem.
func (m Members) Section(ctx context.Context, file *os.File, entry string, opts SectionOptions) (*Reader, error) {
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, os.ErrInvalid
	}
	if entry == "" {
		return &Reader{SectionReader: io.NewSectionReader(file, 0, info.Size())}, nil
	}
	key := memberKey{file.Name(), entry}
	cache := m.Cache
	if opts.StoredOnly {
		cache = nil
	}
	if cache != nil {
		if data := cache.lookup(key, info); data != nil {
			return &Reader{SectionReader: io.NewSectionReader(bytes.NewReader(data), 0, int64(len(data))), CacheHit: true}, nil
		}
	}
	archive, err := OpenZip(ctx, file, info.Size())
	if err != nil {
		return nil, err
	}
	var item *zip.File
	for _, f := range archive.File {
		if f.Name == entry {
			if item != nil || !m.Readable(f, opts.StoredOnly) {
				return nil, zip.ErrFormat
			}
			item = f
		}
	}
	if item == nil {
		return nil, os.ErrNotExist
	}
	offset, err := item.DataOffset()
	if err != nil || offset < 0 || offset > info.Size() || item.CompressedSize64 > uint64(info.Size()-offset) {
		return nil, zip.ErrFormat
	}
	size := int64(item.UncompressedSize64)
	if item.Method == zip.Store {
		return &Reader{SectionReader: io.NewSectionReader(file, offset, size)}, nil
	}
	if opts.MetadataOnly {
		return &Reader{SectionReader: io.NewSectionReader(bytes.NewReader(nil), 0, size)}, nil
	}
	select {
	case inflateSlots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	buf, err := inflate(item)
	if err != nil {
		<-inflateSlots
		return nil, err
	}
	if cache != nil {
		if current, err := file.Stat(); err == nil && sameSource(current, info) {
			cache.record(key, info, buf)
		}
	}
	return &Reader{SectionReader: io.NewSectionReader(bytes.NewReader(buf), 0, size), inflated: true}, nil
}

func inflate(item *zip.File) ([]byte, error) {
	src, err := item.Open()
	if err != nil {
		return nil, err
	}
	defer src.Close()
	buf := make([]byte, item.UncompressedSize64)
	if _, err := io.ReadFull(src, buf); err != nil {
		return nil, err
	}
	// Read past the declared length to force archive/zip's CRC and size checks.
	// For entries without a data descriptor it skips a zero CRC.
	if _, err := io.ReadFull(src, []byte{0}); err != io.EOF || (item.CRC32 == 0 && crc32.ChecksumIEEE(buf) != 0) {
		return nil, zip.ErrChecksum
	}
	return buf, nil
}

func EntryName(item Resource) string {
	if item.Entry != nil {
		return *item.Entry
	}
	return ""
}

func (m Members) Size(item Resource) (int64, error) {
	f, err := os.Open(item.File)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	section, err := m.Section(context.Background(), f, EntryName(item), SectionOptions{MetadataOnly: true})
	if err != nil {
		return 0, err
	}
	defer section.Close()
	return section.Size(), nil
}
