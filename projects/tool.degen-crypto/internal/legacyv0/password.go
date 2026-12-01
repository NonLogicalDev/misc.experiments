package legacyv0

import (
	"crypto/md5"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"unicode/utf16"

	unixcrypt "github.com/nathanaelle/password/v2"
	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/md4"
)

// PasswordHashes preserves the legacy password-set formats. A nil seed selects
// random salts; a non-nil seed reproduces the original deterministic salts.
func PasswordHashes(password string, seed *string) (map[string]string, error) {
	if len([]byte(password)) > 72 {
		return nil, errors.New("bcrypt password must not exceed 72 bytes")
	}
	salt := func(size int) ([]byte, error) {
		if seed != nil {
			return Seed(*seed, "", size), nil
		}
		value := make([]byte, size)
		if _, err := rand.Read(value); err != nil {
			return nil, fmt.Errorf("generate password salt: %w", err)
		}
		return value, nil
	}
	salt16, err := salt(16)
	if err != nil {
		return nil, err
	}
	bcryptSalt := base64.NewEncoding("./ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789").WithPadding(base64.NoPadding).EncodeToString(salt16)
	crypter, ok := unixcrypt.BCRYPT.CrypterFound("$2b$12$" + bcryptSalt)
	if !ok {
		return nil, errors.New("invalid bcrypt salt")
	}
	encoded := crypter.Crypt([]byte(password)).String()
	// The library omits the default cost from its output; bcrypt requires it.
	bcrypt := "$2b$12$" + strings.TrimPrefix(encoded, "$2b$")
	cryptSalt := func(size int) (string, error) {
		raw, err := salt(size)
		if err != nil {
			return "", err
		}
		encoded := base64.RawStdEncoding.EncodeToString(raw)
		encoded = strings.NewReplacer("+", ".", "/", ".").Replace(encoded)
		return encoded[:size], nil
	}
	// NT hashes are required by Samba; they are MD4 over UTF-16LE password bytes.
	units := utf16.Encode([]rune(password))
	utf16le := make([]byte, 2*len(units))
	for i, unit := range units {
		binary.LittleEndian.PutUint16(utf16le[2*i:], unit)
	}
	nt := md4.New()
	_, _ = nt.Write(utf16le)
	result := map[string]string{"bcrypt": bcrypt, "nt_hash": strings.ToUpper(hex.EncodeToString(nt.Sum(nil)))}
	for _, entry := range []struct {
		name   string
		size   int
		driver unixcrypt.Definition
	}{
		{"apr_md5", 8, unixcrypt.APR1}, {"sha256_crypt", 16, unixcrypt.SHA256},
		{"sha512_crypt", 16, unixcrypt.SHA512}, {"md5_crypt", 8, unixcrypt.MD5},
	} {
		s, err := cryptSalt(entry.size)
		if err != nil {
			return nil, err
		}
		result[entry.name] = entry.driver.Crypt([]byte(password), []byte(s), nil)
	}
	sha := sha1.Sum([]byte(password))
	md := md5.Sum([]byte(password))
	result["sha1"] = "{SHA}" + base64.StdEncoding.EncodeToString(sha[:])
	result["md5_legacy"] = "{MD5}" + base64.StdEncoding.EncodeToString(md[:])
	argonSalt, err := salt(16)
	if err != nil {
		return nil, err
	}
	key := argon2.IDKey([]byte(password), argonSalt, 2, 65536, 1, 32)
	result["argon2"] = "$argon2id$v=19$m=65536,t=2,p=1$" + base64.RawStdEncoding.EncodeToString(argonSalt) + "$" + base64.RawStdEncoding.EncodeToString(key)
	return result, nil
}
