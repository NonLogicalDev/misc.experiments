package cli

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/binary"
	"encoding/json"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"github.com/NonLogicalDev/misc.experiments/projects/tool.degen-crypto/internal/legacyv0"
	"io"
	"math"
	"net"
	"os"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

func parsePrivateKey(text string) (crypto.Signer, error) {
	if key, err := ssh.ParseRawPrivateKey([]byte(text)); err == nil {
		if signer, ok := key.(crypto.Signer); ok {
			return signer, nil
		}
	}
	block, _ := pem.Decode([]byte(text))
	if block == nil {
		return nil, errors.New("invalid private key PEM")
	}
	if k, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
		if signer, ok := k.(crypto.Signer); ok {
			return signer, nil
		}
	}
	if k, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		return k, nil
	}
	if k, err := x509.ParseECPrivateKey(block.Bytes); err == nil {
		return k, nil
	}
	return nil, errors.New("unsupported or encrypted private key")
}
func keyType(key crypto.Signer, sshStyle bool) string {
	switch k := key.(type) {
	case *rsa.PrivateKey:
		return fmt.Sprintf("rsa%d", k.N.BitLen())
	case *ecdsa.PrivateKey:
		if sshStyle {
			curveNames := map[int]string{256: "secp256r1", 384: "secp384r1", 521: "secp521r1"}
			return fmt.Sprintf("ec%d(%s)", k.Curve.Params().BitSize, curveNames[k.Curve.Params().BitSize])
		}
		return fmt.Sprintf("ec%d", k.Curve.Params().BitSize)
	case ed25519.PrivateKey:
		return "ed25519"
	default:
		return "unknown"
	}
}
func certificateInput(path string, in *os.File) (string, error) {
	if path == "-" {
		b, e := io.ReadAll(in)
		return string(b), e
	}
	b, e := os.ReadFile(path)
	return string(b), e
}
func certificateOutput(out io.Writer, result, metadata any, pretty bool) error {
	e := json.NewEncoder(out)
	e.SetEscapeHTML(false)
	if pretty {
		e.SetIndent("", "  ")
	}
	return e.Encode(map[string]any{"result": result, "_metadata": metadata})
}

// bundleCertificate validates CA material before emitting the legacy JSON envelope.
func bundleCertificate(command string, args []string, in *os.File, out, errOut io.Writer) int {
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	fs.SetOutput(errOut)
	var certPath, keyPath, pubPath string
	var pretty bool
	fs.StringVar(&keyPath, "key", "", "Private key file")
	fs.StringVar(&keyPath, "k", "", "Private key file")
	if command == "bundle-ssh-ca" {
		fs.StringVar(&keyPath, "private-key", "", "Private key file")
		fs.StringVar(&pubPath, "public-key", "", "Public key file")
		fs.StringVar(&pubPath, "u", "", "Public key file")
	} else {
		fs.StringVar(&certPath, "cert", "", "Certificate file")
		fs.StringVar(&certPath, "c", "", "Certificate file")
	}
	fs.BoolVar(&pretty, "pretty", false, "Pretty JSON")
	fs.BoolVar(&pretty, "p", false, "Pretty JSON")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() != 0 || keyPath == "" || (command == "bundle-ca" && (certPath == "" || certPath == "-" && keyPath == "-")) {
		fmt.Fprintln(errOut, "certificate and key inputs are required and cannot both use stdin")
		return 2
	}
	keyText, err := certificateInput(keyPath, in)
	if err != nil {
		fmt.Fprintln(errOut, "cannot read private key:", err)
		return 1
	}
	signer, err := parsePrivateKey(keyText)
	if err != nil {
		fmt.Fprintln(errOut, "invalid private key:", err)
		return 1
	}
	if command == "bundle-ssh-ca" {
		pub, err := ssh.NewPublicKey(signer.Public())
		if err != nil {
			fmt.Fprintln(errOut, "invalid SSH key:", err)
			return 1
		}
		public := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub)))
		if pubPath != "" {
			text, e := certificateInput(pubPath, in)
			if e != nil {
				fmt.Fprintln(errOut, "cannot read public key:", e)
				return 1
			}
			parsed, _, _, _, e := ssh.ParseAuthorizedKey([]byte(text))
			if e != nil || !bytes.Equal(parsed.Marshal(), pub.Marshal()) {
				fmt.Fprintln(errOut, "public key does not match private key")
				return 1
			}
			public = strings.TrimSpace(text)
		}
		result := map[string]any{"private_key": strings.TrimSpace(keyText), "public_key": public}
		meta := map[string]any{
			"bundled_from_files":   true,
			"key_type":             keyType(signer, true),
			"public_key_generated": pubPath == "",
		}
		if err = certificateOutput(out, result, meta, pretty); err != nil {
			fmt.Fprintln(errOut, "cannot write bundle")
			return 1
		}
		return 0
	}
	certText, err := certificateInput(certPath, in)
	if err != nil {
		fmt.Fprintln(errOut, "cannot read certificate:", err)
		return 1
	}
	block, _ := pem.Decode([]byte(certText))
	if block == nil {
		fmt.Fprintln(errOut, "invalid certificate PEM")
		return 1
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		fmt.Fprintln(errOut, "invalid certificate:", err)
		return 1
	}
	public, err := x509.MarshalPKIXPublicKey(signer.Public())
	if err != nil {
		fmt.Fprintln(errOut, "invalid key:", err)
		return 1
	}
	certPublic, err := x509.MarshalPKIXPublicKey(cert.PublicKey)
	if err != nil || !bytes.Equal(public, certPublic) {
		fmt.Fprintln(errOut, "CA key does not match certificate")
		return 1
	}
	if !cert.IsCA {
		fmt.Fprintln(errOut, "Warning: certificate is not a CA certificate")
	}
	first := func(v []string) any {
		if len(v) > 0 {
			return v[0]
		}
		return nil
	}
	subject := map[string]any{
		"CN": cert.Subject.CommonName, "O": first(cert.Subject.Organization),
		"OU": first(cert.Subject.OrganizationalUnit), "C": first(cert.Subject.Country),
		"ST": first(cert.Subject.Province), "L": first(cert.Subject.Locality),
	}
	result := map[string]any{
		"certificate": certText, "private_key": keyText,
		"subject": subject, "serial_number": cert.SerialNumber.String(),
	}
	meta := map[string]any{
		"bundled_from_files": true, "is_ca": cert.IsCA, "key_type": keyType(signer, false),
		"not_valid_before": cert.NotBefore.Format("2006-01-02T15:04:05+00:00"),
		"not_valid_after":  cert.NotAfter.Format("2006-01-02T15:04:05+00:00"),
	}
	if err = certificateOutput(out, result, meta, pretty); err != nil {
		fmt.Fprintln(errOut, "cannot write bundle")
		return 1
	}
	return 0
}

type repeatedStrings []string

func (r *repeatedStrings) String() string     { return strings.Join(*r, ",") }
func (r *repeatedStrings) Set(s string) error { *r = append(*r, s); return nil }
func certificateTime(value string, fallback time.Time) (time.Time, error) {
	if value == "" {
		return fallback, nil
	}
	if n, err := strconv.ParseFloat(value, 64); err == nil {
		if math.IsInf(n, 0) || math.IsNaN(n) || n > float64(math.MaxInt64) || n < float64(math.MinInt64) {
			return time.Time{}, errors.New("invalid timestamp")
		}
		seconds, fraction := math.Modf(n)
		return time.Unix(int64(seconds), int64(fraction*1e9)).UTC(), nil
	}
	if parsed, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return parsed.UTC(), nil
	}
	for _, layout := range []string{"2006-01-02T15:04:05.999999999", "2006-01-02 15:04:05.999999999", "2006-01-02"} {
		if parsed, err := time.ParseInLocation(layout, value, time.UTC); err == nil {
			return parsed, nil
		}
	}
	return time.Time{}, errors.New("invalid timestamp")
}
func certificateKey(seed *string, kind string) (crypto.Signer, error) {
	switch kind {
	case "ed25519":
		if seed != nil {
			return ed25519.NewKeyFromSeed(legacyv0.Seed(*seed, "asym/ed25519", 32)), nil
		}
		_, k, e := ed25519.GenerateKey(rand.Reader)
		return k, e
	case "rsa2048", "rsa4096":
		bits := 2048
		if kind == "rsa4096" {
			bits = 4096
		}
		if seed != nil {
			return legacyv0.RSA(*seed, bits)
		}
		return rsa.GenerateKey(rand.Reader, bits)
	case "ec256", "ec384", "ec521":
		curves := map[string]struct {
			name  string
			curve elliptic.Curve
		}{"ec256": {"secp256r1", elliptic.P256()}, "ec384": {"secp384r1", elliptic.P384()}, "ec521": {"secp521r1", elliptic.P521()}}
		c := curves[kind]
		if seed != nil {
			return legacyv0.ECDSA(*seed, c.name)
		}
		return ecdsa.GenerateKey(c.curve, rand.Reader)
	default:
		return nil, fmt.Errorf("unsupported key type %q", kind)
	}
}
func bundleData(source string, in *os.File, errOut io.Writer) (map[string]json.RawMessage, error) {
	if source != "-" && !strings.HasPrefix(source, "@") && !strings.HasPrefix(source, "env:") && !strings.HasPrefix(source, "fd:") && !strings.HasPrefix(source, "prompt:") && !strings.HasPrefix(source, "\\") {
		if info, err := os.Stat(source); err == nil && info.Mode().IsRegular() {
			source = "@" + source
		}
	}
	text, err := readInput(source, in, errOut)
	if err != nil {
		return nil, err
	}
	var m map[string]json.RawMessage
	if err = json.Unmarshal([]byte(text), &m); err != nil {
		return nil, err
	}
	if result, ok := m["result"]; ok {
		if err = json.Unmarshal(result, &m); err != nil {
			return nil, err
		}
	}
	return m, nil
}
func bundleText(m map[string]json.RawMessage, key string) (string, error) {
	var s string
	if err := json.Unmarshal(m[key], &s); err != nil || s == "" {
		return "", fmt.Errorf("missing %s in CA bundle", key)
	}
	return s, nil
}
func encodePrivate(key crypto.Signer, openssh bool) (string, error) {
	if openssh {
		block, err := ssh.MarshalPrivateKey(key, "")
		if err != nil {
			return "", err
		}
		return string(pem.EncodeToMemory(block)), nil
	}
	switch k := key.(type) {
	case *rsa.PrivateKey:
		return string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(k)})), nil
	case *ecdsa.PrivateKey:
		b, e := x509.MarshalECPrivateKey(k)
		if e != nil {
			return "", e
		}
		return string(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: b})), nil
	default:
		return "", errors.New("unsupported X.509 subject key")
	}
}

// runCertificate dispatches legacy certificate and CA-bundling commands.
func runCertificate(command string, args []string, in *os.File, out, errOut io.Writer) int {
	if command == "bundle-ca" || command == "bundle-ssh-ca" {
		return bundleCertificate(command, args, in, out, errOut)
	}
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	fs.SetOutput(errOut)
	var seed optionalString
	var hostname, prefix, suffix, keyKind, signWith, from, to, certType, source, force string
	var pretty, isCA, server, client, code, email, encipher bool
	var days, pathLen int
	var serial optionalString
	var dns, ips, principals repeatedStrings
	var org, ou, country, state, locality string
	fs.StringVar(&hostname, "hostname", "", "Hostname")
	fs.StringVar(&hostname, "h", "", "Hostname")
	fs.Var(&seed, "seed", "Seed")
	fs.Var(&seed, "s", "Seed")
	fs.StringVar(&prefix, "seed-prefix", "", "Seed prefix")
	fs.StringVar(&suffix, "seed-suffix", "", "Seed suffix")
	fs.BoolVar(&pretty, "pretty", false, "Pretty output")
	fs.BoolVar(&pretty, "p", false, "Pretty output")
	fs.StringVar(&keyKind, "key-type", "", "Key type")
	fs.StringVar(&keyKind, "k", "", "Key type")
	fs.StringVar(&signWith, "sign-with", "", "CA bundle")
	if command == "derive-x509" {
		fs.StringVar(&org, "organization", "", "Organization")
		fs.StringVar(&org, "o", "", "Organization")
		fs.StringVar(&ou, "organizational-unit", "", "Organizational unit")
		fs.StringVar(&ou, "ou", "", "Organizational unit")
		fs.StringVar(&country, "country", "", "Country")
		fs.StringVar(&country, "c", "", "Country")
		fs.StringVar(&state, "state", "", "State")
		fs.StringVar(&locality, "locality", "", "Locality")
		fs.IntVar(&days, "validity-days", 365, "Validity days")
		fs.IntVar(&days, "v", 365, "Validity days")
		fs.StringVar(&from, "not-valid-before", "", "Start time")
		fs.StringVar(&to, "not-valid-after", "", "End time")
		fs.BoolVar(&isCA, "is-ca", false, "CA certificate")
		fs.IntVar(&pathLen, "path-length", -1, "CA path length")
		fs.Var(&dns, "san-dns", "DNS name")
		fs.Var(&ips, "san-ip", "IP address")
		fs.BoolVar(&server, "server-auth", false, "Server authentication")
		fs.BoolVar(&client, "client-auth", false, "Client authentication")
		fs.BoolVar(&code, "code-signing", false, "Code signing")
		fs.BoolVar(&email, "email-protection", false, "Email protection")
		fs.BoolVar(&encipher, "key-encipherment", false, "Key encipherment")
	} else if command == "derive-ssh-cert" {
		fs.StringVar(&certType, "cert-type", "host", "Certificate type")
		fs.StringVar(&certType, "t", "host", "Certificate type")
		fs.Var(&principals, "principals", "Principal")
		fs.Var(&principals, "n", "Principal")
		fs.IntVar(&days, "valid-days", 30, "Validity days")
		fs.IntVar(&days, "d", 30, "Validity days")
		fs.StringVar(&from, "valid-from", "", "Start time")
		fs.StringVar(&to, "valid-to", "", "End time")
		fs.Var(&serial, "serial", "Serial")
		fs.StringVar(&source, "source-address", "", "Source address")
		fs.StringVar(&force, "force-command", "", "Forced command")
		fs.StringVar(&signWith, "w", "", "CA bundle")
	} else {
		fmt.Fprintln(errOut, "unsupported certificate command")
		return 2
	}
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() != 0 || hostname == "" || (command == "derive-x509" && !seed.set) || (command == "derive-ssh-cert" && signWith == "") {
		fmt.Fprintln(errOut, "missing or invalid certificate arguments")
		return 2
	}
	fail := func(err error) int { fmt.Fprintln(errOut, "certificate generation failed:", err); return 1 }
	var phrase *string
	if seed.set {
		s, err := readInput(seed.value, in, errOut)
		if err != nil {
			return fail(err)
		}
		s = prefix + strings.TrimSpace(s) + suffix
		phrase = &s
	} else if prefix != "" || suffix != "" {
		return fail(errors.New("seed phrase is required with prefix or suffix"))
	}
	if keyKind == "" {
		if command == "derive-x509" {
			keyKind = "rsa2048"
		} else {
			keyKind = "ed25519"
		}
	}
	if command == "derive-x509" && (keyKind == "ed25519") {
		return fail(errors.New("unsupported X.509 key type"))
	}
	if command == "derive-ssh-cert" && keyKind == "ec521" {
		return fail(errors.New("unsupported SSH certificate key type"))
	}
	key, err := certificateKey(phrase, keyKind)
	if err != nil {
		return fail(err)
	}
	start, err := certificateTime(from, time.Now().UTC())
	if err != nil {
		return fail(err)
	}
	end, err := certificateTime(to, start.Add(time.Duration(days)*24*time.Hour))
	if err != nil {
		return fail(err)
	}
	var caMap map[string]json.RawMessage
	if signWith != "" {
		caMap, err = bundleData(signWith, in, errOut)
		if err != nil {
			return fail(err)
		}
	}
	metadata := map[string]any{
		"derivation_method": "system-random", "iterations": 0, "key_type": keyKind,
		"deterministic_key": phrase != nil, "seed_fingerprint_sha256": nil,
		"seed_prefix": prefix, "seed_suffix": suffix, "seed_entropy": nil,
	}
	if phrase != nil {
		metadata["derivation_method"] = "PBKDF2-HMAC-SHA512"
		metadata["iterations"] = 2048
		metadata["seed_fingerprint_sha256"] = fingerprint(*phrase)
		metadata["seed_entropy"] = entropy(*phrase)
	}
	var result map[string]any
	if command == "derive-ssh-cert" {
		caText, e := bundleText(caMap, "private_key")
		if e != nil {
			return fail(e)
		}
		ca, e := parsePrivateKey(caText)
		if e != nil {
			return fail(e)
		}
		caSigner, e := ssh.NewSignerFromKey(ca)
		if e != nil {
			return fail(e)
		}
		pub, e := ssh.NewPublicKey(key.Public())
		if e != nil {
			return fail(e)
		}
		if certType != "user" && certType != "host" {
			return fail(errors.New("invalid SSH certificate type"))
		}
		typ := uint32(ssh.HostCert)
		if certType == "user" {
			typ = ssh.UserCert
		}
		if len(principals) == 0 {
			principals = []string{hostname}
		}
		if start.Unix() < 0 || end.Unix() < 0 {
			return fail(errors.New("invalid certificate timestamp"))
		}
		var sn uint64
		if serial.set {
			sn, e = strconv.ParseUint(serial.value, 10, 64)
			if e != nil {
				return fail(e)
			}
		} else if phrase != nil {
			sn = legacyv0.SSHSerial(*phrase)
		} else {
			var b [8]byte
			if _, e = rand.Read(b[:]); e != nil {
				return fail(e)
			}
			sn = binary.BigEndian.Uint64(b[:])
			if sn == 0 {
				sn = 1
			}
		}
		cert, e := legacyv0.SSHCertificate(legacyv0.SSHCertificateRequest{
			PublicKey: pub, CA: caSigner, Serial: sn, Type: typ, KeyID: hostname,
			Principals: principals, ValidAfter: uint64(start.Unix()), ValidBefore: uint64(end.Unix()),
			SourceAddress: source, ForceCommand: force,
		})
		if e != nil {
			return fail(e)
		}
		private, e := encodePrivate(key, true)
		if e != nil {
			return fail(e)
		}
		caPublic := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(caSigner.PublicKey())))
		if raw, ok := caMap["public_key"]; ok {
			var supplied string
			if json.Unmarshal(raw, &supplied) == nil && supplied != "" {
				p, _, _, _, e := ssh.ParseAuthorizedKey([]byte(supplied))
				if e != nil || !bytes.Equal(p.Marshal(), caSigner.PublicKey().Marshal()) {
					return fail(errors.New("CA public key does not match private key"))
				}
				caPublic = supplied
			}
		}
		result = map[string]any{
			"private_key": private, "certificate": strings.TrimSpace(string(ssh.MarshalAuthorizedKey(cert))),
			"public_key": strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub))), "ca_public_key": caPublic,
			"cert_type": certType, "key_id": hostname, "principals": principals,
			"valid_from": start.Unix(), "valid_to": end.Unix(), "serial_number": sn,
			"source_address": nullable(source), "force_command": nullable(force),
		}
		metadata["cert_type"] = certType
		metadata["ca_signed"] = true
		metadata["deterministic_serial"] = phrase != nil
	} else {
		usage := x509.KeyUsageDigitalSignature
		if server || encipher {
			usage |= x509.KeyUsageKeyEncipherment
		}
		if isCA {
			usage |= x509.KeyUsageCertSign | x509.KeyUsageCRLSign
		}
		var eku []x509.ExtKeyUsage
		ekuNames := []string{}
		for _, v := range []struct {
			enabled bool
			usage   x509.ExtKeyUsage
			name    string
		}{{server, x509.ExtKeyUsageServerAuth, "serverAuth"}, {client, x509.ExtKeyUsageClientAuth, "clientAuth"}, {code, x509.ExtKeyUsageCodeSigning, "codeSigning"}, {email, x509.ExtKeyUsageEmailProtection, "emailProtection"}} {
			if v.enabled {
				eku = append(eku, v.usage)
				ekuNames = append(ekuNames, v.name)
			}
		}
		var addresses []net.IP
		for _, s := range ips {
			ip := net.ParseIP(s)
			if ip == nil {
				return fail(fmt.Errorf("invalid IP address %q", s))
			}
			addresses = append(addresses, ip)
		}
		req := legacyv0.X509CertificateRequest{
			Subject: legacyv0.X509Name{
				CommonName: hostname, Organization: org, OrganizationalUnit: ou,
				Country: country, State: state, Locality: locality,
			},
			SubjectKey: key, Serial: legacyv0.X509Serial(*phrase),
			NotBefore: start, NotAfter: end, IsCA: isCA, KeyUsage: usage,
			ExtKeyUsage: eku, DNSNames: dns, IPAddresses: addresses,
		}
		if pathLen >= 0 {
			req.PathLength = &pathLen
		}
		var issuer any
		if caMap != nil {
			ct, e := bundleText(caMap, "certificate")
			if e != nil {
				return fail(e)
			}
			kt, e := bundleText(caMap, "private_key")
			if e != nil {
				return fail(e)
			}
			block, _ := pem.Decode([]byte(ct))
			if block == nil {
				return fail(errors.New("invalid CA certificate"))
			}
			req.CA, e = x509.ParseCertificate(block.Bytes)
			if e != nil {
				return fail(e)
			}
			req.CAKey, e = parsePrivateKey(kt)
			if e != nil {
				return fail(e)
			}
			issuer = certificateSubject(req.CA.Subject, false)
		}
		cert, der, e := legacyv0.X509Certificate(req)
		if e != nil {
			return fail(e)
		}
		private, e := encodePrivate(key, false)
		if e != nil {
			return fail(e)
		}
		usageNames := []string{"digitalSignature"}
		if server || encipher {
			usageNames = append(usageNames, "keyEncipherment")
		}
		if isCA {
			usageNames = append(usageNames, "keyCertSign", "cRLSign")
		}
		result = map[string]any{
			"private_key": private,
			"certificate": string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})),
			"subject":     certificateSubject(cert.Subject, true), "issuer": issuer,
			"serial_number": cert.SerialNumber.String(), "validity_days": days,
			"key_usage": usageNames, "extended_key_usage": ekuNames,
			"san_dns": nullableSlice(dns), "san_ip": nullableSlice(ips), "path_length": req.PathLength,
		}
		metadata["is_ca"] = isCA
		metadata["ca_signed"] = caMap != nil
		metadata["deterministic_serial"] = true
	}
	if err = certificateOutput(out, result, metadata, pretty); err != nil {
		return fail(err)
	}
	return 0
}
func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}
func nullableSlice(s []string) any {
	if len(s) == 0 {
		return nil
	}
	return s
}
func certificateSubject(n pkix.Name, includeLocal bool) map[string]any {
	first := func(s []string) any {
		if len(s) > 0 {
			return s[0]
		}
		return nil
	}
	m := map[string]any{"CN": nullable(n.CommonName), "O": first(n.Organization), "OU": first(n.OrganizationalUnit), "C": first(n.Country)}
	if includeLocal {
		m["ST"] = first(n.Province)
		m["L"] = first(n.Locality)
	}
	return m
}
