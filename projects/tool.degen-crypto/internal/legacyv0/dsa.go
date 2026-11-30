package legacyv0

import (
	"crypto/dsa"
	"crypto/sha256"
	"fmt"
	"math/big"
)

// DSA derives the legacy PyCryptodome/FIPS 186-4 key identity. DSA is
// retained solely for compatibility with existing users of the v0 provider.
func DSA(phrase string, bits int) (*dsa.PrivateKey, error) {
	nbits := map[int]int{1024: 160, 2048: 224, 3072: 256}[bits]
	if nbits == 0 {
		return nil, fmt.Errorf("unsupported DSA size: %d", bits)
	}
	rng := NewRandom(Seed(phrase, fmt.Sprintf("asym/dsa/%d", bits), 64))
	upperQ := new(big.Int).Lsh(big.NewInt(1), uint(nbits-1))
	var seed []byte
	var q *big.Int
	for {
		seed = make([]byte, 64)
		_, _ = rng.Read(seed)
		digest := sha256.Sum256(seed)
		q = new(big.Int).And(new(big.Int).SetBytes(digest[:]), new(big.Int).Sub(upperQ, big.NewInt(1)))
		q.Or(q, upperQ)
		q.SetBit(q, 0, 1)
		if isProbablePrime(rng, q) {
			break
		}
	}
	blocks := (bits+255)/256 - 1
	rem := bits - 1 - blocks*256
	upperP := new(big.Int).Lsh(big.NewInt(1), uint(bits-1))
	var p *big.Int
	for offset := 1; ; offset += blocks + 1 {
		w := new(big.Int)
		for j := 0; j <= blocks; j++ {
			input := append(append([]byte(nil), seed...), big.NewInt(int64(offset+j)).Bytes()...)
			digest := sha256.Sum256(input)
			v := new(big.Int).SetBytes(digest[:])
			if j == blocks {
				v.And(v, new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), uint(rem)), big.NewInt(1)))
			}
			w.Add(w, new(big.Int).Lsh(v, uint(j*256)))
		}
		x := new(big.Int).Add(w, upperP)
		c := new(big.Int).Mod(x, new(big.Int).Lsh(new(big.Int).Set(q), 1))
		p = new(big.Int).Sub(x, new(big.Int).Sub(c, big.NewInt(1)))
		if p.BitLen() == bits && isProbablePrime(rng, p) {
			break
		}
	}
	exponent := new(big.Int).Div(new(big.Int).Sub(p, big.NewInt(1)), q)
	var g *big.Int
	for count := int64(1); ; count++ {
		input := append(append([]byte(nil), seed...), []byte("ggen")...)
		input = append(input, 1)
		input = append(input, big.NewInt(count).Bytes()...)
		digest := sha256.Sum256(input)
		g = new(big.Int).Exp(new(big.Int).SetBytes(digest[:]), exponent, p)
		if g.Cmp(big.NewInt(1)) != 0 {
			break
		}
	}
	c := randomInteger(rng, nbits+64, true)
	x := new(big.Int).Add(new(big.Int).Mod(c, new(big.Int).Sub(q, big.NewInt(1))), big.NewInt(1))
	y := new(big.Int).Exp(g, x, p)
	return &dsa.PrivateKey{PublicKey: dsa.PublicKey{Parameters: dsa.Parameters{P: p, Q: q, G: g}, Y: y}, X: x}, nil
}
