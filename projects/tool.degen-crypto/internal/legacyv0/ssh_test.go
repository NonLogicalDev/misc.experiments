package legacyv0

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// OpenSSH independently parses the generated private keys.
func TestSSHPrivateKeysMatchPublicKeys(t *testing.T) {
	keygen, err := exec.LookPath("ssh-keygen")
	if err != nil {
		t.Skip("ssh-keygen not available")
	}
	for name, derive := range map[string]func(string, string) (SSHKey, error){"ed25519": Ed25519SSH, "ecdsa": ECDSASSH, "rsa": func(seed, host string) (SSHKey, error) {
		key, err := RSA(seed, 2048)
		if err != nil {
			return SSHKey{}, err
		}
		return serializeSSH(key, &key.PublicKey, host, "rsa", "RSA")
	}} {
		t.Run(name, func(t *testing.T) {
			key, err := derive("synthetic fixture seed", "fixture.test")
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(t.TempDir(), "key")
			if err := os.WriteFile(path, []byte(key.PrivateKey), 0600); err != nil {
				t.Fatal(err)
			}
			output, err := exec.Command(keygen, "-y", "-f", path).CombinedOutput()
			if err != nil {
				t.Fatalf("ssh-keygen: %v: %s", err, output)
			}
			fields := strings.Fields(string(output))
			want := strings.Fields(key.PublicKey)
			if len(fields) < 2 || len(want) < 2 || fields[0] != want[0] || fields[1] != want[1] {
				t.Fatal("private key does not match generated public key")
			}
		})
	}
}

// This independent legacy parser check is optional for normal Go development.
// DEGEN_PYTHON may point to a Python with cryptography installed for migration checks.
func TestDSAPrivateKeyWithLegacyParser(t *testing.T) {
	python := os.Getenv("DEGEN_PYTHON")
	if python == "" {
		t.Skip("set DEGEN_PYTHON to the legacy Python interpreter")
	}
	key, err := DSASSH("synthetic fixture seed", "fixture.test")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "key")
	if err := os.WriteFile(path, []byte(key.PrivateKey), 0600); err != nil {
		t.Fatal(err)
	}
	script := `import sys
from cryptography.hazmat.primitives import serialization
key = serialization.load_ssh_private_key(open(sys.argv[1], "rb").read(), password=None)
print(key.public_key().public_bytes(serialization.Encoding.OpenSSH, serialization.PublicFormat.OpenSSH).decode())`
	out, err := exec.Command(python, "-c", script, path).Output()
	if err != nil {
		t.Fatalf("legacy parser: %v: %s", err, out)
	}
	fields, want := strings.Fields(string(out)), strings.Fields(key.PublicKey)
	if len(fields) < 2 || fields[0] != want[0] || fields[1] != want[1] {
		t.Fatal("DSA private key does not match its public key")
	}
}
