package legacyv0

import (
	"crypto/sha256"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/hex"
	"math/big"
	"testing"
)

func TestDSA1024MatchesPythonFixture(t *testing.T) {
	key, err := DSA("compatibility-test-seed", 1024)
	if err != nil {
		t.Fatal(err)
	}
	params, err := asn1.Marshal(struct{ P, Q, G *big.Int }{key.P, key.Q, key.G})
	if err != nil {
		t.Fatal(err)
	}
	public, err := asn1.Marshal(key.Y)
	if err != nil {
		t.Fatal(err)
	}
	der, err := asn1.Marshal(struct {
		Algorithm pkix.AlgorithmIdentifier
		PublicKey asn1.BitString
	}{
		pkix.AlgorithmIdentifier{Algorithm: asn1.ObjectIdentifier{1, 2, 840, 10040, 4, 1}, Parameters: asn1.RawValue{FullBytes: params}},
		asn1.BitString{Bytes: public, BitLength: len(public) * 8},
	})
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(der)
	const want = "61b5bb42f0e1273fa5c44f81c7fd7143be090ccbae864cf0361a8f9e92975bc5"
	if got := hex.EncodeToString(digest[:]); got != want {
		t.Fatalf("SPKI digest = %s, want %s", got, want)
	}
}
