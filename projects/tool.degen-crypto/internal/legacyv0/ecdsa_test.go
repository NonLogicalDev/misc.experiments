package legacyv0

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"testing"
)

func TestECDSAP256MatchesPythonFixture(t *testing.T) {
	key, err := ECDSAP256("compatibility-test-seed")
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(der)
	const want = "e5883a717ae50d488bc398adeae4def915910f3de491c8391633507380d0307c"
	if got := hex.EncodeToString(digest[:]); got != want {
		t.Fatalf("SPKI digest = %s, want %s", got, want)
	}
}

func TestECDSAAdditionalCurvesMatchPythonFixtures(t *testing.T) {
	for _, tc := range []struct{ curve, want string }{
		{"secp384r1", "cc75a8f39ee638c3550289da3953c846a442e910f9670623629ac012a4724e13"},
		{"secp521r1", "502efb505ddcd5c1bb09f139523bd0ec8204b434246a4b152052413e8425dd01"},
	} {
		key, err := ECDSA("synthetic fixture seed", tc.curve)
		if err != nil {
			t.Fatal(err)
		}
		der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
		if err != nil {
			t.Fatal(err)
		}
		digest := sha256.Sum256(der)
		if got := hex.EncodeToString(digest[:]); got != tc.want {
			t.Errorf("%s: got %s, want %s", tc.curve, got, tc.want)
		}
	}
	if _, err := ECDSA("fixture", "invalid"); err == nil {
		t.Fatal("unknown curve must be rejected")
	}
}
