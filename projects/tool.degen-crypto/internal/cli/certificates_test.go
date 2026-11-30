package cli

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func certRun(t *testing.T, command string, args ...string) map[string]json.RawMessage {
	t.Helper()
	var out, err bytes.Buffer
	if code := runCertificate(command, args, os.Stdin, &out, &err); code != 0 {
		t.Fatalf("%s returned %d: %s", command, code, err.String())
	}
	var env struct {
		Result map[string]json.RawMessage `json:"result"`
	}
	if e := json.Unmarshal(out.Bytes(), &env); e != nil {
		t.Fatal(e)
	}
	return env.Result
}
func certString(t *testing.T, r map[string]json.RawMessage, key string) string {
	t.Helper()
	var s string
	if e := json.Unmarshal(r[key], &s); e != nil {
		t.Fatal(e)
	}
	return s
}
func certWrite(t *testing.T, name, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if e := os.WriteFile(p, []byte(content), 0600); e != nil {
		t.Fatal(e)
	}
	return p
}
func TestX509CertificateCLIEndToEnd(t *testing.T) {
	ca := certRun(t, "derive-x509", "--hostname", "Synthetic CA", "--seed", "synthetic", "--key-type", "ec256", "--is-ca", "--not-valid-before", "2026-01-01T00:00:00Z")
	caCert := certString(t, ca, "certificate")
	caKey := certString(t, ca, "private_key")
	bundle := certRun(t, "bundle-ca", "--cert", certWrite(t, "ca.crt", caCert), "--key", certWrite(t, "ca.key", caKey))
	bundleBytes, e := json.Marshal(map[string]any{"result": bundle})
	if e != nil {
		t.Fatal(e)
	}
	p := certWrite(t, "bundle.json", string(bundleBytes))
	child := certRun(t, "derive-x509", "--hostname", "example.test", "--seed", "synthetic-child", "--key-type", "ec256", "--sign-with", "@"+p, "--san-dns", "example.test", "--server-auth", "--not-valid-before", "2026-01-01T00:00:00Z")
	block, _ := pem.Decode([]byte(certString(t, child, "certificate")))
	crt, e := x509.ParseCertificate(block.Bytes)
	if e != nil {
		t.Fatal(e)
	}
	block, _ = pem.Decode([]byte(caCert))
	issuer, e := x509.ParseCertificate(block.Bytes)
	if e != nil {
		t.Fatal(e)
	}
	if e = crt.CheckSignatureFrom(issuer); e != nil {
		t.Fatal(e)
	}
	if e = crt.VerifyHostname("example.test"); e != nil {
		t.Fatal(e)
	}
}
func TestSSHCertificateCLIEndToEnd(t *testing.T) {
	_, ca, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	pemBlock, e := ssh.MarshalPrivateKey(ca, "")
	if e != nil {
		t.Fatal(e)
	}
	path := certWrite(t, "ca.key", string(pem.EncodeToMemory(pemBlock)))
	bundle := certRun(t, "bundle-ssh-ca", "--private-key", path)
	b, e := json.Marshal(map[string]any{"result": bundle})
	if e != nil {
		t.Fatal(e)
	}
	bundlePath := certWrite(t, "ca.json", string(b))
	result := certRun(t, "derive-ssh-cert", "--hostname", "alice", "--seed", "compatibility-test-seed", "--cert-type", "user", "--sign-with", "@"+bundlePath, "--valid-from", "2026-01-01T00:00:00Z", "--valid-to", "2026-12-31T00:00:00Z", "--principals", "alice")
	key, _, _, _, e := ssh.ParseAuthorizedKey([]byte(certString(t, result, "certificate")))
	if e != nil {
		t.Fatal(e)
	}
	cert, ok := key.(*ssh.Certificate)
	if !ok {
		t.Fatal("not a certificate")
	}
	if cert.Serial != 4557384943788642400 || cert.KeyId != "alice" || len(cert.Extensions) != 5 {
		t.Fatal("incorrect certificate fields")
	}
	signer, e := ssh.NewSignerFromKey(ca)
	if e != nil {
		t.Fatal(e)
	}
	if !bytes.Equal(cert.SignatureKey.Marshal(), signer.PublicKey().Marshal()) {
		t.Fatal("incorrect CA")
	}
}

func TestCertificateCLIRejectsInvalidInputs(t *testing.T) {
	cases := []struct {
		command string
		args    []string
	}{
		{"derive-x509", []string{"--hostname", "example.test"}},
		{"derive-x509", []string{"--hostname", "example.test", "--seed", "fixture", "--key-type", "ec256", "--san-ip", "bad-ip"}},
		{"derive-ssh-cert", []string{"--hostname", "alice", "--seed", "fixture"}},
		{"bundle-ca", []string{"--cert", "-", "--key", "-"}},
	}
	for _, tc := range cases {
		t.Run(tc.command+strings.Join(tc.args, "/"), func(t *testing.T) {
			var out, errOut bytes.Buffer
			if code := runCertificate(tc.command, tc.args, os.Stdin, &out, &errOut); code == 0 {
				t.Fatal("accepted invalid arguments")
			}
			if out.Len() != 0 {
				t.Fatal("invalid command emitted result")
			}
		})
	}
}
