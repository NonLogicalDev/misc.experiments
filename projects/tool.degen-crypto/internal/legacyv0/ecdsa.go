package legacyv0

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/sha256"
	"fmt"
	"math/big"
)

// ECDSA derives an original v0 EC key using the named legacy curve.
func ECDSA(phrase, curveName string) (*ecdsa.PrivateKey, error) {
	var curve elliptic.Curve
	switch curveName {
	case "secp256r1":
		curve = elliptic.P256()
	case "secp384r1":
		curve = elliptic.P384()
	case "secp521r1":
		curve = elliptic.P521()
	default:
		return nil, fmt.Errorf("unsupported EC curve: %s", curveName)
	}
	seed := Seed(phrase, "asym/ec/"+curveName, 64)
	mac := hmac.New(sha256.New, seed)
	_, _ = mac.Write([]byte("ec-private-key"))
	d := new(big.Int).SetBytes(mac.Sum(nil))
	if d.Sign() == 0 || d.Cmp(curve.Params().N) >= 0 {
		return nil, fmt.Errorf("legacy EC scalar out of range")
	}
	x, y := curve.ScalarBaseMult(d.Bytes())
	return &ecdsa.PrivateKey{PublicKey: ecdsa.PublicKey{Curve: curve, X: x, Y: y}, D: d}, nil
}

// ECDSAP256 derives the v0 P-256 key used by the SSH key-set command.
func ECDSAP256(phrase string) (*ecdsa.PrivateKey, error) { return ECDSA(phrase, "secp256r1") }
