// Package legacyv0 implements the original deterministic derivation contract.
// These rules must remain stable because deployed identities depend on them.
package legacyv0

import (
	"crypto/hmac"
	"crypto/sha512"
	"encoding/binary"

	"golang.org/x/crypto/pbkdf2"
	"golang.org/x/text/cases"
	"golang.org/x/text/language"
	"golang.org/x/text/unicode/norm"
)

// Seed derives bytes using the original Python text normalization and PBKDF2 parameters.
func Seed(phrase, salt string, size int) []byte {
	password := norm.NFKD.String(cases.Lower(language.Und).String(phrase))
	return pbkdf2.Key([]byte(password), []byte(norm.NFKD.String(salt)), 2048, size, sha512.New)
}

// Random reproduces the legacy RNG's call boundaries: unused bytes at the end
// of each Read are discarded, because the original provider does not buffer them.
type Random struct {
	seed    []byte
	counter uint64
}

func NewRandom(seed []byte) *Random {
	return &Random{seed: append([]byte(nil), seed...)}
}

func (r *Random) Read(p []byte) (int, error) {
	for offset := 0; offset < len(p); {
		var counter [8]byte
		binary.BigEndian.PutUint64(counter[:], r.counter)
		r.counter++
		mac := hmac.New(sha512.New, r.seed)
		_, _ = mac.Write(counter[:])
		offset += copy(p[offset:], mac.Sum(nil))
	}
	return len(p), nil
}
