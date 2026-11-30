package legacyv0

import (
	"crypto/rsa"
	"fmt"
	"math/big"
)

// RSA derives the v0 RSA identity. The legacy implementation uses the
// PyCryptodome FIPS 186-4 candidate and primality sequence; the standard Go
// RSA generator consumes randomness differently and changes existing keys.
func RSA(phrase string, bits int) (*rsa.PrivateKey, error) {
	return RSAWithContext(phrase, bits, fmt.Sprintf("asym/rsa/%d", bits))
}

// RSAWithContext derives the original RSA key for a specified public context.
func RSAWithContext(phrase string, bits int, context string) (*rsa.PrivateKey, error) {
	if bits < 1024 {
		return nil, fmt.Errorf("unsupported RSA size: %d", bits)
	}
	rng := NewRandom(Seed(phrase, context, 64))
	e := big.NewInt(65537)
	one := big.NewInt(1)
	half := bits / 2
	pbits := bits - half
	minP := new(big.Int).Sqrt(new(big.Int).Lsh(big.NewInt(1), uint(2*pbits-1)))
	minQ := new(big.Int).Sqrt(new(big.Int).Lsh(big.NewInt(1), uint(2*half-1)))
	distance := new(big.Int).Lsh(big.NewInt(1), uint(half-100))
	var p, q, d, n *big.Int
	for {
		filter := func(v, min *big.Int) bool {
			if v.Cmp(min) <= 0 {
				return false
			}
			return new(big.Int).GCD(nil, nil, new(big.Int).Sub(v, one), e).Cmp(one) == 0
		}
		p = probablePrime(rng, pbits, func(v *big.Int) bool { return filter(v, minP) })
		q = probablePrime(rng, half, func(v *big.Int) bool {
			if !filter(v, minQ) {
				return false
			}
			return new(big.Int).Abs(new(big.Int).Sub(v, p)).Cmp(distance) > 0
		})
		n = new(big.Int).Mul(p, q)
		pm := new(big.Int).Sub(p, one)
		qm := new(big.Int).Sub(q, one)
		lcm := new(big.Int).Div(new(big.Int).Mul(pm, qm), new(big.Int).GCD(nil, nil, pm, qm))
		d = new(big.Int).ModInverse(e, lcm)
		if n.BitLen() == bits || d.Cmp(new(big.Int).Lsh(big.NewInt(1), uint(half))) >= 0 {
			break
		}
	}
	if p.Cmp(q) > 0 {
		p, q = q, p
	}
	key := &rsa.PrivateKey{PublicKey: rsa.PublicKey{N: n, E: 65537}, D: d, Primes: []*big.Int{p, q}}
	if err := key.Validate(); err != nil {
		return nil, fmt.Errorf("validate legacy RSA key: %w", err)
	}
	key.Precompute()
	return key, nil
}

// randomInteger mirrors Crypto.Math.Integer.random, including separate reads
// for the leading byte and remaining bytes.
func randomInteger(rng *Random, bits int, exact bool) *big.Int {
	size := (bits + 7) / 8
	buf := make([]byte, size)
	_, _ = rng.Read(buf[:1])
	_, _ = rng.Read(buf[1:])
	significant := uint(bits - (size-1)*8)
	if exact {
		buf[0] |= 1 << (significant - 1)
	}
	buf[0] &= byte((1 << significant) - 1)
	return new(big.Int).SetBytes(buf)
}

func randomRange(rng *Random, min, max *big.Int) *big.Int {
	limit := new(big.Int).Sub(max, min)
	for {
		n := randomInteger(rng, limit.BitLen(), false)
		if n.Cmp(limit) <= 0 {
			return n.Add(n, min)
		}
	}
}

func probablePrime(rng *Random, bits int, filter func(*big.Int) bool) *big.Int {
	for {
		candidate := randomInteger(rng, bits, true)
		candidate.SetBit(candidate, 0, 1)
		if filter(candidate) && isProbablePrime(rng, candidate) {
			return candidate
		}
	}
}

// The primality sequence is compatible with PyCryptodome's documented
// FIPS 186-4 Miller-Rabin and Lucas checks; random bases use its call order.
// Its Python 3 sieve uses an unconsumed map, so adding trial division here
// would alter RNG consumption and change established RSA identities.
func isProbablePrime(rng *Random, n *big.Int) bool {
	ranges := []struct{ below, iterations int }{{220, 30}, {280, 20}, {390, 15}, {512, 10}, {620, 7}, {740, 6}, {890, 5}, {1200, 4}, {1700, 3}, {3700, 2}}
	iterations := 1
	for _, r := range ranges {
		if n.BitLen() < r.below {
			iterations = r.iterations
			break
		}
	}
	one := big.NewInt(1)
	nm1 := new(big.Int).Sub(n, one)
	m := new(big.Int).Set(nm1)
	powers := 0
	for m.Bit(0) == 0 {
		m.Rsh(m, 1)
		powers++
	}
	for i := 0; i < iterations; i++ {
		base := randomRange(rng, big.NewInt(2), new(big.Int).Sub(n, big.NewInt(2)))
		z := new(big.Int).Exp(base, m, n)
		if z.Cmp(one) == 0 || z.Cmp(nm1) == 0 {
			continue
		}
		passed := false
		for j := 1; j < powers; j++ {
			z.Exp(z, big.NewInt(2), n)
			if z.Cmp(nm1) == 0 {
				passed = true
				break
			}
			if z.Cmp(one) == 0 {
				return false
			}
		}
		if !passed {
			return false
		}
	}
	return lucasPrime(n)
}

func lucasPrime(n *big.Int) bool {
	root := new(big.Int).Sqrt(n)
	if new(big.Int).Mul(root, root).Cmp(n) == 0 {
		return false
	}
	var d int64 = 5
	for {
		db := big.NewInt(d)
		if n.Cmp(new(big.Int).Abs(db)) != 0 {
			j := big.Jacobi(db, n)
			if j == 0 {
				return false
			}
			if j == -1 {
				break
			}
		}
		if d > 0 {
			d = -(d + 2)
		} else {
			d = -d + 2
		}
	}
	k := new(big.Int).Add(n, big.NewInt(1))
	u, v := big.NewInt(1), big.NewInt(1)
	db := big.NewInt(d)
	halfMod := func(x *big.Int) *big.Int {
		if x.Bit(0) == 1 {
			x.Add(x, n)
		}
		return x.Rsh(x, 1).Mod(x, n)
	}
	for i := k.BitLen() - 2; i >= 0; i-- {
		ut := new(big.Int).Mod(new(big.Int).Mul(u, v), n)
		vt := halfMod(new(big.Int).Add(new(big.Int).Mul(v, v), new(big.Int).Mul(new(big.Int).Mul(u, u), db)))
		if k.Bit(i) == 1 {
			u = halfMod(new(big.Int).Add(ut, vt))
			v = halfMod(new(big.Int).Add(vt, new(big.Int).Mul(ut, db)))
		} else {
			u, v = ut, vt
		}
	}
	return u.Sign() == 0
}
