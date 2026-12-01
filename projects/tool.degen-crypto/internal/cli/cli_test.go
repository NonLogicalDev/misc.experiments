package cli

import (
	"bytes"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func inputFile(t *testing.T, value string) *os.File {
	t.Helper()
	path := filepath.Join(t.TempDir(), "input")
	if err := os.WriteFile(path, []byte(value), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Close() })
	return f
}
func invoke(t *testing.T, args []string, input string) (int, []byte, string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code := Run(args, inputFile(t, input), &out, &errOut)
	return code, out.Bytes(), errOut.String()
}
func TestSSHKeyCommandMatchesLegacyFixture(t *testing.T) {
	seed := filepath.Join(t.TempDir(), "seed")
	if err := os.WriteFile(seed, []byte("  compatibility-test-seed\n"), 0600); err != nil {
		t.Fatal(err)
	}
	code, out, stderr := invoke(t, []string{"derive-ssh-key", "-a", "--hostname", "fixture.test", "--seed", "@" + seed, "--pretty"}, "")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, stderr)
	}
	var value struct {
		Result struct {
			Hostname string `json:"hostname"`
			Keys     map[string]struct {
				PublicKey  string `json:"public_key"`
				PrivateKey string `json:"private_key"`
			} `json:"keys"`
		} `json:"result"`
	}
	if err := json.Unmarshal(out, &value); err != nil {
		t.Fatal(err)
	}
	if value.Result.Hostname != "fixture.test" || len(value.Result.Keys) != 4 {
		t.Fatal("unexpected SSH key result")
	}
	key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(value.Result.Keys["rsa"].PublicKey))
	if err != nil {
		t.Fatal(err)
	}
	public, ok := key.(ssh.CryptoPublicKey)
	if !ok {
		t.Fatal("RSA public key is unavailable")
	}
	der, err := x509.MarshalPKIXPublicKey(public.CryptoPublicKey())
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(der)
	if got := hex.EncodeToString(digest[:]); got != "22fcda0f2582b13da2196872a17283f7b46bf689524e2a49c6816bb24ebfd4ae" {
		t.Fatalf("RSA public key digest: %s", got)
	}
}
func TestPasswordCommandMatchesLegacyQuietEnvelope(t *testing.T) {
	code, out, stderr := invoke(t, []string{"derive-passwd-set", "--seed", "synthetic fixture seed", "--quiet"}, "synthetic password\n")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, stderr)
	}
	var value struct {
		Result struct {
			Hashes map[string]string `json:"hashes"`
		} `json:"result"`
		Metadata map[string]any `json:"_metadata"`
	}
	if err := json.Unmarshal(out, &value); err != nil {
		t.Fatal(err)
	}
	if len(value.Result.Hashes) != 9 || value.Metadata["deterministic"] != true || value.Metadata["seed_used"] != true {
		t.Fatal("unexpected password result")
	}
	if strings.Contains(stderr, "synthetic password") {
		t.Fatal("password leaked to stderr")
	}
}
func TestMissingSeedFailsWithoutOutputOrPasswordLeak(t *testing.T) {
	code, out, stderr := invoke(t, []string{"derive-passwd-set", "--seed", "@/missing-degen-fixture"}, "synthetic password\n")
	if code == 0 || len(out) != 0 || strings.Contains(stderr, "synthetic password") {
		t.Fatal("missing seed must fail without leaking password or emitting output")
	}
}
func TestUnportedCommandFailsExplicitly(t *testing.T) {
	code, out, _ := invoke(t, []string{"unknown-command"}, "")
	if code == 0 || len(out) != 0 {
		t.Fatal("unported commands must fail closed")
	}
}

func TestSeedSourcesAndEntropyMatchLegacy(t *testing.T) {
	t.Setenv("DEGEN_SYNTHETIC_SEED", "  synthetic fixture seed\n")
	code, out, stderr := invoke(t, []string{"derive-ssh-key", "--hostname", "fixture.test", "--seed", "env:DEGEN_SYNTHETIC_SEED"}, "")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, stderr)
	}
	var value struct {
		Metadata struct {
			Entropy struct {
				Length   int     `json:"length"`
				Shannon  float64 `json:"shannon_entropy_bits"`
				Min      float64 `json:"min_entropy_bits"`
				Relative float64 `json:"relative_entropy"`
				Strength float64 `json:"estimated_strength_bits"`
				Quality  string  `json:"quality"`
			} `json:"seed_entropy"`
		} `json:"_metadata"`
	}
	if err := json.Unmarshal(out, &value); err != nil {
		t.Fatal(err)
	}
	got := value.Metadata.Entropy
	if got.Length != 22 || got.Shannon != 3.61 || got.Min != 2.46 || got.Relative != 0.549 || got.Strength != 79.35 || got.Quality != "fair" {
		t.Fatalf("unexpected entropy metadata: %+v", got)
	}
}
