package cli

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
)

func TestPGPCommandSyntheticIdentity(t *testing.T) {
	var out, errs bytes.Buffer
	rc := runPGP("derive-pgp-key", []string{"-i", "Example <example@example.test>", "-s", "synthetic seed"}, os.Stdin, &out, &errs)
	if rc != 0 {
		t.Fatalf("exit %d: %s", rc, errs.String())
	}
	var payload struct {
		Result struct {
			KeyInfo struct {
				Fingerprint string `json:"fingerprint"`
				KeySize     string `json:"key_size"`
			} `json:"key_info"`
		} `json:"result"`
		Metadata struct {
			Deterministic bool `json:"deterministic"`
		} `json:"_metadata"`
	}
	if err := json.Unmarshal(out.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Result.KeyInfo.Fingerprint != "41C1D8AD5D7E52C707C07A3CEE378AA3C186A661" || payload.Result.KeyInfo.KeySize != "Curve25519" || !payload.Metadata.Deterministic {
		t.Fatalf("unexpected output: %+v", payload)
	}
}

func TestPGPCommandValidatesInputs(t *testing.T) {
	cases := [][]string{{}, {"-i", "alice", "--key-spec", "rsa:123"}, {"-i", "alice", "--seed-prefix", "abc"}, {"-i", "alice", "--created-date", "invalid"}, {"-i", "alice", "--purpose", "invalid"}}
	for _, args := range cases {
		var out, errs bytes.Buffer
		if rc := runPGP("derive-pgp-key", args, os.Stdin, &out, &errs); rc == 0 {
			t.Errorf("accepted %v", args)
		}
	}
}
