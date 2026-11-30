package legacyv0

import (
	"crypto/ed25519"
	"testing"

	"golang.org/x/crypto/ssh"
)

func TestEd25519SSHMatchesPythonFixture(t *testing.T) {
	key, err := Ed25519SSH("synthetic fixture seed", "fixture.test")
	if err != nil {
		t.Fatal(err)
	}
	const want = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIzP3ClY8JICRKOfC9hl392ASrsz8fHdumNdGh60mVWv fixture.test-ed25519"
	if key.PublicKey != want {
		t.Fatalf("public key = %q, want %q", key.PublicKey, want)
	}
	if key.Fingerprint != "SHA256:X5v91ZSNwx9b/WxmvuWfSfJGYeVy2+npI4PBrCBjdMc" {
		t.Fatalf("fingerprint = %q", key.Fingerprint)
	}
	parsed, err := ssh.ParseRawPrivateKey([]byte(key.PrivateKey))
	if err != nil {
		t.Fatal(err)
	}
	private, ok := parsed.(*ed25519.PrivateKey)
	if !ok {
		t.Fatalf("unexpected private key type %T", parsed)
	}
	public, err := ssh.NewPublicKey(private.Public())
	if err != nil {
		t.Fatal(err)
	}
	if ssh.FingerprintSHA256(public) != key.Fingerprint {
		t.Fatal("private and public keys differ")
	}
}
