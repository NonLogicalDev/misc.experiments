package legacyv0

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"fmt"
	"math/big"
	"net"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestCertificateSerialsMatchPythonV0(t *testing.T) {
	seed := "compatibility-test-seed"
	if got := SSHSerial(seed); got != 4557384943788642400 {
		t.Fatalf("SSH serial: %d", got)
	}
	if got := X509Serial(seed).String(); got != "361073234966548003141254794822207447676228234511" {
		t.Fatalf("X509 serial: %s", got)
	}
}

func TestSSHCertificateSignsAndPreservesOptions(t *testing.T) {
	_, ca, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(ca)
	if err != nil {
		t.Fatal(err)
	}
	_, subject, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := ssh.NewPublicKey(subject.Public())
	if err != nil {
		t.Fatal(err)
	}
	now := uint64(time.Now().Unix())
	cert, err := SSHCertificate(SSHCertificateRequest{PublicKey: pub, CA: signer, Serial: SSHSerial("compatibility-test-seed"), Type: ssh.UserCert, KeyID: "test", Principals: []string{"alice"}, ValidAfter: now - 10, ValidBefore: now + 60, ForceCommand: "echo test", Extensions: map[string]string{"permit-pty": "custom"}})
	if err != nil {
		t.Fatal(err)
	}
	if cert.Serial != 4557384943788642400 || cert.CriticalOptions["force-command"] != "echo test" || cert.Extensions["permit-pty"] != "custom" || len(cert.Extensions) != 5 {
		t.Fatalf("unexpected certificate fields: %+v", cert)
	}
	if err := (&ssh.CertChecker{SupportedCriticalOptions: []string{"force-command"}}).CheckCert("alice", cert); err != nil {
		t.Fatalf("certificate signature: %v", err)
	}
	parsed, _, _, _, err := ssh.ParseAuthorizedKey(ssh.MarshalAuthorizedKey(cert))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(parsed.Marshal(), cert.Marshal()) {
		t.Fatal("SSH wire round-trip changed certificate")
	}
}

func TestX509CertificateSignsAndValidatesIssuer(t *testing.T) {
	_, caKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	ca, _, err := X509Certificate(X509CertificateRequest{Subject: X509Name{CommonName: "Example CA", Organization: "Example", Country: "US"}, SubjectKey: caKey, Serial: big.NewInt(2), NotBefore: now, NotAfter: now.Add(48 * time.Hour), IsCA: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign})
	if err != nil {
		t.Fatal(err)
	}
	if err := ca.CheckSignatureFrom(ca); err != nil {
		t.Fatal(err)
	}
	_, subject, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	req := X509CertificateRequest{Subject: X509Name{CommonName: "example.test"}, SubjectKey: subject, CA: ca, CAKey: caKey, Serial: X509Serial("compatibility-test-seed"), NotBefore: now, NotAfter: now.Add(24 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, DNSNames: []string{"example.test"}, IPAddresses: []net.IP{net.ParseIP("192.0.2.1")}}
	cert, _, err := X509Certificate(req)
	if err != nil {
		t.Fatal(err)
	}
	if err := cert.CheckSignatureFrom(ca); err != nil {
		t.Fatal(err)
	}
	if err := cert.VerifyHostname("example.test"); err != nil {
		t.Fatal(err)
	}
	if cert.SerialNumber.Cmp(req.Serial) != 0 || cert.IsCA || len(cert.ExtKeyUsage) != 1 || !bytes.Equal(cert.AuthorityKeyId, ca.SubjectKeyId) {
		t.Fatal("certificate fields differ")
	}
	_, wrong, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	req.CAKey = wrong
	if _, _, err := X509Certificate(req); err == nil {
		t.Fatal("accepted mismatched CA key")
	}
}

// Values are from the Python v0 backend with a synthetic seed and fixed validity.
func TestX509CertificateMatchesPythonFields(t *testing.T) {
	key, err := ECDSAP256("compatibility-test-seed")
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	cert, _, err := X509Certificate(X509CertificateRequest{Subject: X509Name{CommonName: "example.test", Organization: "Example", Country: "US"}, SubjectKey: key, Serial: X509Serial("compatibility-test-seed"), NotBefore: start, NotAfter: start.Add(365 * 24 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, DNSNames: []string{"example.test"}, IPAddresses: []net.IP{net.ParseIP("192.0.2.1")}})
	if err != nil {
		t.Fatal(err)
	}
	if cert.SignatureAlgorithm != x509.ECDSAWithSHA256 || cert.Subject.CommonName != "example.test" || cert.Subject.Organization[0] != "Example" || cert.Subject.Country[0] != "US" {
		t.Fatalf("certificate fields: %+v", cert.Subject)
	}
	if got := fmt.Sprintf("%x", cert.SubjectKeyId); got != "b0058e8a5b92d0760a7e677c14b937c6daf795b8" {
		t.Fatalf("subject key ID: %s", got)
	}
	if !bytes.Equal(cert.SubjectKeyId, cert.AuthorityKeyId) || cert.KeyUsage != x509.KeyUsageDigitalSignature || !cert.BasicConstraintsValid || cert.IsCA || len(cert.DNSNames) != 1 || !cert.IPAddresses[0].Equal(net.ParseIP("192.0.2.1")) {
		t.Fatal("certificate extensions differ from Python v0")
	}
	if err := cert.CheckSignature(cert.SignatureAlgorithm, cert.RawTBSCertificate, cert.Signature); err != nil {
		t.Fatal(err)
	}
}
