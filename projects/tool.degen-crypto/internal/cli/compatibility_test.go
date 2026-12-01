package cli

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// This opt-in test compares both complete providers with a synthetic seed.
// It never reads the operator's production seed or host keys.
func TestSSHCommandAgainstLegacyProvider(t *testing.T) {
	python, dir := os.Getenv("DEGEN_PYTHON"), os.Getenv("DEGEN_LEGACY_DIR")
	if python == "" || dir == "" {
		t.Skip("set DEGEN_PYTHON and DEGEN_LEGACY_DIR for migration verification")
	}
	seed := filepath.Join(t.TempDir(), "seed")
	if err := os.WriteFile(seed, []byte("compatibility-test-seed\n"), 0600); err != nil {
		t.Fatal(err)
	}
	args := []string{"derive-ssh-key", "-a", "--hostname", "fixture.test", "--seed", "@" + seed, "--pretty"}
	old := exec.Command(python, append([]string{"-m", "degen_crypto"}, args...)...)
	old.Dir = dir
	old.Env = append(os.Environ(), "PYTHONPATH="+filepath.Join(dir, "pkg"))
	oldOutput, err := old.Output()
	if err != nil {
		t.Fatalf("legacy provider: %v", err)
	}
	code, newOutput, stderr := invoke(t, args, "")
	if code != 0 {
		t.Fatalf("Go provider exit %d: %s", code, stderr)
	}
	type item struct {
		PublicKey   string `json:"public_key"`
		Fingerprint string `json:"fingerprint_sha256"`
		Algorithm   string `json:"algorithm"`
	}
	type envelope struct {
		Result struct {
			Hostname string          `json:"hostname"`
			Keys     map[string]item `json:"keys"`
		} `json:"result"`
	}
	var previous, current envelope
	if err := json.Unmarshal(oldOutput, &previous); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(newOutput, &current); err != nil {
		t.Fatal(err)
	}
	if previous.Result.Hostname != current.Result.Hostname || len(previous.Result.Keys) != len(current.Result.Keys) {
		t.Fatal("result shape differs")
	}
	for name, want := range previous.Result.Keys {
		if got := current.Result.Keys[name]; got != want {
			t.Errorf("%s public identity differs from legacy", name)
		}
	}
}

func TestPasswordCommandAgainstLegacyProvider(t *testing.T) {
	python, dir := os.Getenv("DEGEN_PYTHON"), os.Getenv("DEGEN_LEGACY_DIR")
	if python == "" || dir == "" {
		t.Skip("set DEGEN_PYTHON and DEGEN_LEGACY_DIR for migration verification")
	}
	args := []string{"derive-passwd-set", "--seed", "synthetic fixture seed", "--pretty"}
	old := exec.Command(python, append([]string{"-m", "degen_crypto"}, args...)...)
	old.Dir = dir
	old.Env = append(os.Environ(), "PYTHONPATH="+filepath.Join(dir, "pkg"))
	old.Stdin = strings.NewReader("synthetic password\n")
	oldOutput, err := old.Output()
	if err != nil {
		t.Fatalf("legacy provider: %v", err)
	}
	code, newOutput, stderr := invoke(t, args, "synthetic password\n")
	if code != 0 {
		t.Fatalf("Go provider exit %d: %s", code, stderr)
	}
	var previous, current any
	if err := json.Unmarshal(oldOutput, &previous); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(newOutput, &current); err != nil {
		t.Fatal(err)
	}
	if result, ok := current.(map[string]any)["result"].(map[string]any); ok {
		if hashes, ok := result["hashes"].(map[string]any); ok {
			delete(hashes, "nt_hash")
		}
	}
	if !reflect.DeepEqual(previous, current) {
		t.Fatal("password result or metadata differs from legacy provider")
	}
}
