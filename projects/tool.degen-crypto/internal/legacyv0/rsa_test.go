package legacyv0

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"testing"
)

func TestRSA2048MatchesPythonFixture(t *testing.T) {
	key, err := RSA("compatibility-test-seed", 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(der)
	const want = "3131d0fe5d4c0756c3fc74b8fe4c39eeb516cb00d0a3aece24adbc94a62efc85"
	if got := hex.EncodeToString(digest[:]); got != want {
		t.Fatalf("SPKI digest = %s, want %s", got, want)
	}
}

func TestRSA4096MatchesPythonFixture(t *testing.T) {
	key, err := RSA("compatibility-test-seed", 4096)
	if err != nil {
		t.Fatal(err)
	}

	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(der)
	const want = "22fcda0f2582b13da2196872a17283f7b46bf689524e2a49c6816bb24ebfd4ae"
	if got := hex.EncodeToString(digest[:]); got != want {
		t.Fatalf("SPKI digest = %s, want %s", got, want)
	}
}

func TestRSA2048AdditionalPythonFixtures(t *testing.T) {
	for _, tc := range []struct{ seed, want string }{
		{"second independent seed", "8d7fa85fa4d4bb887ed36a0dd5e0de2b700d28adb7feca0d3335eacc10b4f253"},
		{"İstanbul Ångström", "53a77965726283b8ca6a98a0d2869b6f4b20691b4da42002ed1b6d84c71389a7"},
	} {
		key, err := RSA(tc.seed, 2048)
		if err != nil {
			t.Fatal(err)
		}
		der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
		if err != nil {
			t.Fatal(err)
		}
		digest := sha256.Sum256(der)
		if got := hex.EncodeToString(digest[:]); got != tc.want {
			t.Errorf("%q: got %s, want %s", tc.seed, got, tc.want)
		}
	}
}

func TestRSAOddSizeMatchesPythonFixture(t *testing.T) {
	key, err := RSA("synthetic odd length", 1025)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(der)
	const want = "c0dc99faaac22ec549f4378415b5db738ced4b31e8cf0ac7c54cf11c7e68e1ec"
	if got := hex.EncodeToString(digest[:]); got != want {
		t.Fatalf("SPKI digest = %s, want %s", got, want)
	}
}
