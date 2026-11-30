package legacyv0

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/binary"
	"errors"
	"fmt"
	"math/big"
	"net"
	"time"

	"golang.org/x/crypto/ssh"
)

// SSHSerial and X509Serial preserve v0's seed-derived certificate serials.
func SSHSerial(seed string) uint64 {
	serial := binary.BigEndian.Uint64(Seed(seed, "", 32)[:8])
	if serial == 0 {
		return 1
	}
	return serial
}

func X509Serial(seed string) *big.Int {
	b := Seed(seed, "", 32)[:20]
	b[0] &= 0x7f
	serial := new(big.Int).SetBytes(b)
	if serial.Sign() == 0 {
		serial.SetInt64(1)
	}
	return serial
}

// SSHCertificateRequest describes the signed OpenSSH certificate, not the CA or subject private keys.
type SSHCertificateRequest struct {
	PublicKey                   ssh.PublicKey
	CA                          ssh.Signer
	Serial                      uint64
	Type                        uint32
	KeyID                       string
	Principals                  []string
	ValidAfter, ValidBefore     uint64
	SourceAddress, ForceCommand string
	Extensions                  map[string]string
}

// SSHCertificate signs a user or host certificate using the supplied CA.
func SSHCertificate(r SSHCertificateRequest) (*ssh.Certificate, error) {
	if r.PublicKey == nil || r.CA == nil {
		return nil, errors.New("subject key and CA signer are required")
	}
	if r.Type != ssh.UserCert && r.Type != ssh.HostCert {
		return nil, errors.New("certificate type must be user or host")
	}
	if r.ValidBefore <= r.ValidAfter {
		return nil, errors.New("certificate validity must end after it begins")
	}
	cert := &ssh.Certificate{
		Key:             r.PublicKey,
		Serial:          r.Serial,
		CertType:        r.Type,
		KeyId:           r.KeyID,
		ValidPrincipals: append([]string(nil), r.Principals...),
		ValidAfter:      r.ValidAfter,
		ValidBefore:     r.ValidBefore,
		Permissions: ssh.Permissions{
			CriticalOptions: map[string]string{},
			Extensions:      map[string]string{},
		},
	}
	if r.SourceAddress != "" {
		cert.CriticalOptions["source-address"] = r.SourceAddress
	}
	if r.ForceCommand != "" {
		cert.CriticalOptions["force-command"] = r.ForceCommand
	}
	if r.Type == ssh.UserCert {
		for _, key := range []string{
			"permit-X11-forwarding", "permit-agent-forwarding", "permit-port-forwarding",
			"permit-pty", "permit-user-rc",
		} {
			cert.Extensions[key] = ""
		}
	}
	for k, v := range r.Extensions {
		cert.Extensions[k] = v
	}
	if err := cert.SignCert(rand.Reader, r.CA); err != nil {
		return nil, fmt.Errorf("sign SSH certificate: %w", err)
	}
	return cert, nil
}

// X509Name preserves the legacy subject field order when encoding the name.
type X509Name struct{ CommonName, Organization, OrganizationalUnit, Country, State, Locality string }

func (n X509Name) raw() ([]byte, error) {
	if n.Country != "" && len(n.Country) != 2 {
		return nil, errors.New("country must contain two characters")
	}
	if n.CommonName == "" {
		return nil, errors.New("common name is required")
	}
	var rdns pkix.RDNSequence
	for _, a := range []struct {
		oid   asn1.ObjectIdentifier
		value string
	}{
		{asn1.ObjectIdentifier{2, 5, 4, 3}, n.CommonName}, {asn1.ObjectIdentifier{2, 5, 4, 10}, n.Organization},
		{asn1.ObjectIdentifier{2, 5, 4, 11}, n.OrganizationalUnit}, {asn1.ObjectIdentifier{2, 5, 4, 6}, n.Country},
		{asn1.ObjectIdentifier{2, 5, 4, 8}, n.State}, {asn1.ObjectIdentifier{2, 5, 4, 7}, n.Locality},
	} {
		if a.value != "" {
			rdns = append(rdns, []pkix.AttributeTypeAndValue{{Type: a.oid, Value: a.value}})
		}
	}
	return asn1.Marshal(rdns)
}

// X509CertificateRequest supplies explicit subject, usage, validity and signer inputs.
type X509CertificateRequest struct {
	Subject             X509Name
	SubjectKey          crypto.Signer
	CA                  *x509.Certificate
	CAKey               crypto.Signer
	Serial              *big.Int
	NotBefore, NotAfter time.Time
	IsCA                bool
	PathLength          *int
	KeyUsage            x509.KeyUsage
	ExtKeyUsage         []x509.ExtKeyUsage
	DNSNames            []string
	IPAddresses         []net.IP
}

func publicKeyID(public crypto.PublicKey) ([]byte, error) {
	der, err := x509.MarshalPKIXPublicKey(public)
	if err != nil {
		return nil, err
	}
	var info struct {
		Algorithm pkix.AlgorithmIdentifier
		Key       asn1.BitString
	}
	if rest, err := asn1.Unmarshal(der, &info); err != nil || len(rest) > 0 {
		return nil, errors.New("invalid public key encoding")
	}
	sum := sha1.Sum(info.Key.Bytes)
	return sum[:], nil
}

// X509Certificate creates a self-signed or CA-signed certificate with v0 extensions.
func X509Certificate(r X509CertificateRequest) (*x509.Certificate, []byte, error) {
	if r.SubjectKey == nil || r.Serial == nil || r.Serial.Sign() <= 0 || r.Serial.BitLen() > 159 {
		return nil, nil, errors.New("subject key and positive serial of at most 159 bits are required")
	}
	if !r.NotAfter.After(r.NotBefore) {
		return nil, nil, errors.New("certificate validity must end after it begins")
	}
	if r.PathLength != nil && (!r.IsCA || *r.PathLength < 0) {
		return nil, nil, errors.New("path length requires a CA and cannot be negative")
	}
	raw, err := r.Subject.raw()
	if err != nil {
		return nil, nil, err
	}
	ski, err := publicKeyID(r.SubjectKey.Public())
	if err != nil {
		return nil, nil, fmt.Errorf("subject key: %w", err)
	}
	template := &x509.Certificate{
		SerialNumber:          new(big.Int).Set(r.Serial),
		RawSubject:            raw,
		NotBefore:             r.NotBefore,
		NotAfter:              r.NotAfter,
		KeyUsage:              r.KeyUsage,
		ExtKeyUsage:           append([]x509.ExtKeyUsage(nil), r.ExtKeyUsage...),
		BasicConstraintsValid: true,
		IsCA:                  r.IsCA,
		SubjectKeyId:          ski,
		DNSNames:              append([]string(nil), r.DNSNames...),
		IPAddresses:           append([]net.IP(nil), r.IPAddresses...),
	}
	if r.KeyUsage == 0 {
		usage, err := asn1.Marshal(asn1.BitString{})
		if err != nil {
			return nil, nil, err
		}
		template.ExtraExtensions = append(template.ExtraExtensions, pkix.Extension{
			Id: asn1.ObjectIdentifier{2, 5, 29, 15}, Critical: true, Value: usage,
		})
	}
	if r.PathLength != nil {
		template.MaxPathLen = *r.PathLength
		template.MaxPathLenZero = *r.PathLength == 0
	} else {
		template.MaxPathLen = -1
	}
	parent := template
	signer := r.SubjectKey
	if (r.CA == nil) != (r.CAKey == nil) {
		return nil, nil, errors.New("CA certificate and private key must be supplied together")
	}
	if r.CA != nil {
		if !r.CA.IsCA {
			return nil, nil, errors.New("issuer certificate is not a CA")
		}
		certPublic, e := x509.MarshalPKIXPublicKey(r.CA.PublicKey)
		if e != nil {
			return nil, nil, e
		}
		signerPublic, e := x509.MarshalPKIXPublicKey(r.CAKey.Public())
		if e != nil {
			return nil, nil, e
		}
		if !bytes.Equal(certPublic, signerPublic) {
			return nil, nil, errors.New("CA private key does not match CA certificate")
		}
		parentCopy := *r.CA
		parent = &parentCopy
		signer = r.CAKey
	}
	switch signer.Public().(type) {
	case *rsa.PublicKey:
		template.SignatureAlgorithm = x509.SHA256WithRSA
	case *ecdsa.PublicKey:
		template.SignatureAlgorithm = x509.ECDSAWithSHA256
	case ed25519.PublicKey:
		template.SignatureAlgorithm = x509.PureEd25519
	default:
		return nil, nil, errors.New("unsupported certificate signing key")
	}
	template.AuthorityKeyId, err = publicKeyID(signer.Public())
	if err != nil {
		return nil, nil, err
	}
	if r.CA != nil {
		parent.SubjectKeyId = template.AuthorityKeyId
	}
	der, err := x509.CreateCertificate(rand.Reader, template, parent, r.SubjectKey.Public(), signer)
	if err != nil {
		return nil, nil, fmt.Errorf("sign X.509 certificate: %w", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, nil, err
	}
	return cert, der, nil
}
