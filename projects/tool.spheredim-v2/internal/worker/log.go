package worker

import (
	"bytes"
	"io"
	"time"
)

// LogWriter timestamps the first fragment of each received line. Commands
// often report progress with CR and can split CRLF across writes.
type LogWriter struct {
	dst     io.Writer
	buf     bytes.Buffer
	partial bool
	afterCR bool
}

func NewLogWriter(dst io.Writer) *LogWriter {
	return &LogWriter{dst: dst}
}

func (w *LogWriter) Write(p []byte) (int, error) {
	received := time.Now().UTC()
	n := len(p)
	for len(p) > 0 {
		if w.afterCR {
			w.afterCR = false
			if p[0] == '\n' {
				p = p[1:]
				continue
			}
		}
		if !w.partial {
			w.buf.WriteString(received.Format("2006-01-02T15:04:05.000Z "))
		}
		end := bytes.IndexAny(p, "\r\n")
		if end < 0 {
			w.buf.Write(p)
			w.partial = true
			break
		}
		w.buf.Write(p[:end])
		w.buf.WriteByte('\n')
		w.partial = false
		w.afterCR = p[end] == '\r'
		p = p[end+1:]
	}
	// Stream even unterminated lines so the latest output is visible live.
	if _, err := w.buf.WriteTo(w.dst); err != nil {
		return 0, err
	}
	return n, nil
}

func (w *LogWriter) finish() error {
	if !w.partial {
		return nil
	}
	_, err := io.WriteString(w.dst, "\n")
	return err
}
