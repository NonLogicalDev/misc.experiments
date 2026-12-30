package store

import (
	"archive/zip"
	"io"
	"os"
)

func Stored(f *zip.File) bool {
	return f.Mode().IsRegular() && f.Method == zip.Store && f.Flags&1 == 0 &&
		f.CompressedSize64 == f.UncompressedSize64
}

// A member name is an opaque identifier. Never extract it into the filesystem.
func Section(file *os.File, entry string) (*io.SectionReader, error) {
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, os.ErrInvalid
	}
	if entry == "" {
		return io.NewSectionReader(file, 0, info.Size()), nil
	}
	archive, err := zip.NewReader(file, info.Size())
	if err != nil {
		return nil, err
	}
	var item *zip.File
	for _, f := range archive.File {
		if f.Name == entry {
			if item != nil || !Stored(f) {
				return nil, zip.ErrFormat
			}
			item = f
		}
	}
	if item == nil {
		return nil, os.ErrNotExist
	}
	offset, err := item.DataOffset()
	if err != nil || offset < 0 || offset > info.Size() || item.UncompressedSize64 > uint64(info.Size()-offset) {
		return nil, zip.ErrFormat
	}
	return io.NewSectionReader(file, offset, int64(item.UncompressedSize64)), nil
}

func EntryName(item Resource) string {
	if item.Entry != nil {
		return *item.Entry
	}
	return ""
}

func Size(item Resource) (int64, error) {
	f, err := os.Open(item.File)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	section, err := Section(f, EntryName(item))
	if err != nil {
		return 0, err
	}
	return section.Size(), nil
}
