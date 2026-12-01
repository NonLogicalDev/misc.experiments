package legacyv0

import (
	"reflect"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func TestPasswordHashesMatchPythonV0(t *testing.T) {
	seed := "test-seed"
	got, err := PasswordHashes("testpassword", &seed)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"bcrypt":       "$2b$12$tJh13l2Jv5IPlk/GcJaqY.CfIyTnGAfNeqiXtUoNFmNW.o2jZecFm",
		"apr_md5":      "$apr1$vLj35n4L$rvgmhp9kDiBEk6TVDeJnx0",
		"sha256_crypt": "$5$vLj35n4Lx7KRnmBI$KE6bPWazVINUX.O95OfEh08PZmiCJ4VoCzqpw.T.LmD",
		"sha512_crypt": "$6$vLj35n4Lx7KRnmBI$TM.3RsfHW6GUXyD9DyO.ihbOEy64yyXLys6BZMdgJ5hBEMZKVGO.zVl/dctZ5snNTnEYTbk8/./3cxP7Sk1.h1",
		"md5_crypt":    "$1$vLj35n4L$t3ZH8m9bLIl8CrtOjcy8h/",
		"sha1":         "{SHA}i7YRj4/Wk1rQh2o740pxfTJwj/0=",
		"argon2":       "$argon2id$v=19$m=65536,t=2,p=1$vLj35n4Lx7KRnmBIeLcsaA$tXoG6w7jzJCN4xsYMYQime6YcYwQjbqCbq5HdemQlgw",
		"md5_legacy":   "{MD5}4WsquNEjFL9O+9YgOQbqbA==",
	}
	if !reflect.DeepEqual(got, want) {
		for k, v := range want {
			if got[k] != v {
				t.Errorf("%s: got %q, want %q", k, got[k], v)
			}
		}
	}
}

func TestPasswordHashesRandomAndLimit(t *testing.T) {
	a, err := PasswordHashes("testpassword", nil)
	if err != nil {
		t.Fatal(err)
	}
	b, err := PasswordHashes("testpassword", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := bcrypt.CompareHashAndPassword([]byte(a["bcrypt"]), []byte("testpassword")); err != nil {
		t.Fatalf("random bcrypt does not verify: %v", err)
	}
	for _, k := range []string{"bcrypt", "apr_md5", "sha256_crypt", "sha512_crypt", "md5_crypt", "argon2"} {
		if a[k] == b[k] {
			t.Errorf("%s reused salt", k)
		}
	}
	if _, err := PasswordHashes(strings.Repeat("x", 73), nil); err == nil {
		t.Fatal("accepted bcrypt password over 72 bytes")
	}
}

func TestPasswordHashesUnicodePythonV0(t *testing.T) {
	seed := "École"
	got, err := PasswordHashes("päss🔒", &seed)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"bcrypt":       "$2b$12$IwFw0RHDnhwwpBcKMPfUzOr6SoFbqPXg1L4DhCc4Uulg.c3KBC7GK",
		"apr_md5":      "$apr1$KyHy2TJF$KGx7dRLnM4TALVJ4UpDNO1",
		"sha256_crypt": "$5$KyHy2TJFpjyyrDeM$Zd6iX1GyjsL79UA5YMqt83csNjS3vncZEpD3NDfAH1C",
		"sha512_crypt": "$6$KyHy2TJFpjyyrDeM$UW.iFNjKsu2bDFb6oLvEjBiSMxW4SAh4vKZ1rYU4843QYgKflcsy0LhK3JIT1FmDbmV0W4pQflsHkkKF0ZQZz1",
		"md5_crypt":    "$1$KyHy2TJF$VSIAU2fe9x832LIhsvPfF0",
		"sha1":         "{SHA}Qvf1yozOgBxgqxNfwm7ShWMbRYA=",
		"argon2":       "$argon2id$v=19$m=65536,t=2,p=1$KyHy2TJFpjyyrDeMORhW1Q$w09W5ZiZfnj7AR5eAS4ae0zpmZrDsRFToU1IGePokfg",
		"md5_legacy":   "{MD5}IbymrYFjpMkcRwuIhSv3yw==",
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s: got %q, want %q", k, got[k], v)
		}
	}
}

func TestNTHash(t *testing.T) {
	for _, tc := range []struct{ password, want string }{
		{"password", "8846F7EAEE8FB117AD06BDD830B7586C"},
		{"päss🔒", "2C0C59E37B6DE78DD5FB85E2C6696F70"},
	} {
		hashes, err := PasswordHashes(tc.password, nil)
		if err != nil {
			t.Fatal(err)
		}
		if hashes["nt_hash"] != tc.want {
			t.Errorf("nt_hash = %q, want %q", hashes["nt_hash"], tc.want)
		}
	}
}
