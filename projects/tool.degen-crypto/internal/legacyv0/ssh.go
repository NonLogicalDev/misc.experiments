package legacyv0

import (
	"crypto"
	"crypto/dsa"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/binary"
	"encoding/pem"
	"fmt"
	"math/big"
	"strings"

	"golang.org/x/crypto/ssh"
)

// SSHKey is an OpenSSH-compatible key pair and its public fingerprint.
type SSHKey struct {
	PrivateKey  string `json:"private_key"`
	PublicKey   string `json:"public_key"`
	Fingerprint string `json:"fingerprint_sha256"`
	Algorithm   string `json:"algorithm"`
}

func serializeSSH(private crypto.PrivateKey, public crypto.PublicKey, hostname, kind, algorithm string) (SSHKey, error) {
	pub, err := ssh.NewPublicKey(public)
	if err != nil {
		return SSHKey{}, fmt.Errorf("encode SSH public key: %w", err)
	}
	var block *pem.Block
	if key, ok := private.(*dsa.PrivateKey); ok {
		block, err = marshalDSA(key, pub)
	} else {
		block, err = ssh.MarshalPrivateKey(private, "")
	}
	if err != nil {
		return SSHKey{}, fmt.Errorf("encode SSH private key: %w", err)
	}
	return SSHKey{PrivateKey: string(pem.EncodeToMemory(block)), PublicKey: strings.TrimSuffix(string(ssh.MarshalAuthorizedKey(pub)), "\n") + " " + hostname + "-" + kind, Fingerprint: ssh.FingerprintSHA256(pub), Algorithm: algorithm}, nil
}

// x/crypto/ssh supports DSA public keys but does not marshal DSA private keys.
// Encode the documented unencrypted OpenSSH wire format for legacy v0 output.
func marshalDSA(key *dsa.PrivateKey, public ssh.PublicKey) (*pem.Block, error) {
	var check [4]byte
	if _, err := rand.Read(check[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(check[:])
	private := ssh.Marshal(struct {
		Check1, Check2 uint32
		Kind           string
		P, Q, G, Y, X  *big.Int
		Comment        string
	}{n, n, "ssh-dss", key.P, key.Q, key.G, key.Y, key.X, ""})
	for pad := byte(1); len(private)%8 != 0; pad++ {
		private = append(private, pad)
	}
	header := ssh.Marshal(struct {
		Cipher, KDF     string
		Options         []byte
		Count           uint32
		Public, Private []byte
	}{"none", "none", nil, 1, public.Marshal(), private})
	return &pem.Block{Type: "OPENSSH PRIVATE KEY", Bytes: append([]byte("openssh-key-v1\x00"), header...)}, nil
}

// RSASSH derives a v0 RSA-4096 SSH key.
func RSASSH(phrase, hostname string) (SSHKey, error) {
	key, err := RSA(phrase, 4096)
	if err != nil {
		return SSHKey{}, err
	}
	return serializeSSH(key, &key.PublicKey, hostname, "rsa", "RSA")
}

// ECDSASSH derives a v0 P-256 SSH key.
func ECDSASSH(phrase, hostname string) (SSHKey, error) {
	key, err := ECDSAP256(phrase)
	if err != nil {
		return SSHKey{}, err
	}
	return serializeSSH(key, &key.PublicKey, hostname, "ecdsa", "ECDSA (secp256r1)")
}

// DSASSH derives a v0 DSA-1024 SSH key for compatibility.
func DSASSH(phrase, hostname string) (SSHKey, error) {
	key, err := DSA(phrase, 1024)
	if err != nil {
		return SSHKey{}, err
	}
	return serializeSSH(key, &key.PublicKey, hostname, "dsa", "DSA")
}

// SSHKeys implements the v0 command's four key types. Nil seed uses system
// randomness; non-nil seeds preserve established deterministic identities.
func SSHKeys(seed *string, hostname string, all bool) (map[string]SSHKey, error) {
	keys := make(map[string]SSHKey)
	if seed != nil {
		key, err := Ed25519SSH(*seed, hostname)
		if err != nil {
			return nil, err
		}
		keys["ed25519"] = key
		if !all {
			return keys, nil
		}
		for _, item := range []struct {
			name   string
			derive func(string, string) (SSHKey, error)
		}{
			{"rsa", RSASSH}, {"ecdsa", ECDSASSH}, {"dsa", DSASSH},
		} {
			key, err := item.derive(*seed, hostname)
			if err != nil {
				return nil, err
			}
			keys[item.name] = key
		}
		return keys, nil
	}
	_, ed, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	keys["ed25519"], err = serializeSSH(ed, ed.Public(), hostname, "ed25519", "Ed25519")
	if err != nil {
		return nil, err
	}
	if !all {
		return keys, nil
	}
	rsaKey, err := rsa.GenerateKey(rand.Reader, 4096)
	if err != nil {
		return nil, err
	}
	keys["rsa"], err = serializeSSH(rsaKey, &rsaKey.PublicKey, hostname, "rsa", "RSA")
	if err != nil {
		return nil, err
	}
	ecKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	keys["ecdsa"], err = serializeSSH(ecKey, &ecKey.PublicKey, hostname, "ecdsa", "ECDSA (secp256r1)")
	if err != nil {
		return nil, err
	}
	var params dsa.Parameters
	if err = dsa.GenerateParameters(&params, rand.Reader, dsa.L1024N160); err != nil {
		return nil, err
	}
	dsaKey := &dsa.PrivateKey{PublicKey: dsa.PublicKey{Parameters: params}}
	if err = dsa.GenerateKey(dsaKey, rand.Reader); err != nil {
		return nil, err
	}
	keys["dsa"], err = serializeSSH(dsaKey, &dsaKey.PublicKey, hostname, "dsa", "DSA")
	if err != nil {
		return nil, err
	}
	return keys, nil
}
