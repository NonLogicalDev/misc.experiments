package legacyv0

import (
	"bytes"
	"crypto"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/ProtonMail/go-crypto/openpgp"
	"github.com/ProtonMail/go-crypto/openpgp/armor"
	"github.com/ProtonMail/go-crypto/openpgp/packet"
)

type PGPRequest struct {
	Seed        *string
	Identity    string
	Algorithm   string
	Curve       string
	Bits        int
	Purpose     string
	Created     time.Time
	ExpiresDays int
}

type PGPKey struct {
	Fingerprint       string   `json:"fingerprint"`
	KeyID             string   `json:"key_id"`
	KeyType           string   `json:"key_type"`
	KeySize           string   `json:"key_size"`
	Created           int64    `json:"created"`
	Expires           *int64   `json:"expires"`
	UsageFlags        []string `json:"usage_flags"`
	PublicKeyArmored  string   `json:"public_key_armored"`
	PrivateKeyArmored string   `json:"private_key_armored"`
}

// PGPKeyDerive preserves the original v0 key material, context and v4 fingerprint.
func PGPKeyDerive(req PGPRequest) (PGPKey, error) {
	var result PGPKey
	if req.Identity == "" {
		return result, fmt.Errorf("identity is required")
	}
	created := req.Created.UTC()
	if req.Created.IsZero() {
		if req.Seed != nil {
			created = time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
		} else {
			created = time.Now().UTC()
		}
	}
	if created.Unix() < 0 || created.Unix() > int64(^uint32(0)) {
		return result, fmt.Errorf("creation time outside OpenPGP v4 range")
	}
	if req.ExpiresDays < 0 || uint64(req.ExpiresDays) > uint64(^uint32(0))/86400 {
		return result, fmt.Errorf("invalid expiration")
	}
	context := "pgp/" + req.Identity + "/" + req.Purpose
	var key *packet.PrivateKey
	var err error
	switch req.Algorithm {
	case "ed25519":
		var material []byte
		if req.Seed != nil {
			material = Seed(*req.Seed, context, 32)
		} else {
			material = make([]byte, 32)
			_, err = rand.Read(material)
			if err != nil {
				return result, err
			}
		}
		key, err = legacyEd25519Packet(material, created)
		result.KeySize = "None"
	case "ecdsa":
		var curve elliptic.Curve
		switch req.Curve {
		case "secp256r1":
			curve = elliptic.P256()
		case "secp384r1":
			curve = elliptic.P384()
		case "secp521r1":
			curve = elliptic.P521()
		default:
			return result, fmt.Errorf("unsupported EC curve %q", req.Curve)
		}
		var private *ecdsa.PrivateKey
		if req.Seed == nil {
			private, err = ecdsa.GenerateKey(curve, rand.Reader)
		} else {
			mac := hmac.New(sha256.New, Seed(*req.Seed, context, 64))
			_, _ = mac.Write([]byte("ec-private-key"))
			d := new(big.Int).SetBytes(mac.Sum(nil))
			if d.Sign() == 0 || d.Cmp(curve.Params().N) >= 0 {
				return result, fmt.Errorf("legacy EC scalar out of range")
			}
			x, y := curve.ScalarBaseMult(d.Bytes())
			private = &ecdsa.PrivateKey{PublicKey: ecdsa.PublicKey{Curve: curve, X: x, Y: y}, D: d}
		}
		if err == nil {
			key, err = legacyECDSAPacket(private, created)
		}
		result.KeySize = req.Curve
	case "rsa":
		bits := req.Bits
		if bits == 0 {
			bits = 4096
		}
		var private *rsa.PrivateKey
		if req.Seed == nil {
			private, err = rsa.GenerateKey(rand.Reader, bits)
		} else {
			private, err = RSAWithContext(*req.Seed, bits, context)
		}
		if err == nil {
			key = packet.NewRSAPrivateKey(created, private)
		}
		result.KeySize = fmt.Sprint(bits)
	default:
		return result, fmt.Errorf("unsupported PGP algorithm %q", req.Algorithm)
	}
	if err != nil {
		return result, err
	}
	sig := &packet.Signature{Version: 4, SigType: packet.SigTypePositiveCert, PubKeyAlgo: key.PubKeyAlgo, Hash: crypto.SHA256, CreationTime: time.Now().UTC(), FlagsValid: true, IssuerKeyId: &key.KeyId, PreferredHash: []uint8{8, 9, 10}, PreferredSymmetric: []uint8{9, 8, 7}, PreferredCompression: []uint8{2, 3, 1}}
	switch req.Purpose {
	case "certify":
		sig.FlagCertify = true
		result.UsageFlags = []string{"Certify"}
	case "sign":
		sig.FlagSign = true
		result.UsageFlags = []string{"Sign"}
	case "encrypt":
		if req.Algorithm == "rsa" {
			sig.FlagEncryptCommunications = true
			sig.FlagEncryptStorage = true
		} else {
			// EdDSA and ECDSA cannot encrypt. The primary certifies the ECDH subkey.
			sig.FlagCertify = true
		}
		result.UsageFlags = []string{"EncryptCommunications", "EncryptStorage"}
	case "authenticate":
		sig.FlagAuthenticate = true
		result.UsageFlags = []string{"Authentication"}
	default:
		return result, fmt.Errorf("unsupported PGP purpose %q", req.Purpose)
	}
	if req.ExpiresDays > 0 {
		seconds := uint32(req.ExpiresDays * 86400)
		sig.KeyLifetimeSecs = &seconds
		expiration := created.Unix() + int64(seconds)
		result.Expires = &expiration
	}
	if err = sig.SignUserId(req.Identity, &key.PublicKey, key, nil); err != nil {
		return result, fmt.Errorf("sign PGP identity: %w", err)
	}
	encode := func(private bool) (string, error) {
		var out bytes.Buffer
		name := "PGP PUBLIC KEY BLOCK"
		if private {
			name = "PGP PRIVATE KEY BLOCK"
		}
		w, e := armor.Encode(&out, name, nil)
		if e != nil {
			return "", e
		}
		if private {
			e = key.Serialize(w)
		} else {
			e = key.PublicKey.Serialize(w)
		}
		if e != nil {
			return "", e
		}
		uid := &packet.UserId{Id: req.Identity}
		if e = uid.Serialize(w); e != nil {
			return "", e
		}
		if e = sig.Serialize(w); e != nil {
			return "", e
		}
		if e = w.Close(); e != nil {
			return "", e
		}
		return out.String(), nil
	}
	result.PublicKeyArmored, err = encode(false)
	if err != nil {
		return result, err
	}
	result.PrivateKeyArmored, err = encode(true)
	if err != nil {
		return result, err
	}
	result.Fingerprint = strings.ToUpper(hex.EncodeToString(key.Fingerprint))
	result.KeyID = result.Fingerprint[len(result.Fingerprint)-16:]
	result.KeyType = req.Algorithm
	result.Created = created.Unix()
	if req.Purpose == "encrypt" && req.Algorithm != "rsa" {
		req.Created = created
		if err := attachPGPEncryptionSubkey(&result, req); err != nil {
			return PGPKey{}, err
		}
	}
	return result, nil
}

// Construct the legacy EdDSA v4 secret packet, then use the OpenPGP library to parse and sign it.
func legacyEd25519Packet(seed []byte, created time.Time) (*packet.PrivateKey, error) {
	private := ed25519.NewKeyFromSeed(seed)
	public := private.Public().(ed25519.PublicKey)
	var body bytes.Buffer
	body.WriteByte(4)
	_ = binary.Write(&body, binary.BigEndian, uint32(created.Unix()))
	body.WriteByte(22)
	oid := []byte{0x2b, 0x06, 0x01, 0x04, 0x01, 0xda, 0x47, 0x0f, 0x01}
	body.WriteByte(byte(len(oid)))
	body.Write(oid)
	point := append([]byte{0x40}, public...)
	writeMPI(&body, point)
	body.WriteByte(0)
	var secret bytes.Buffer
	writeMPI(&secret, seed)
	body.Write(secret.Bytes())
	var sum uint16
	for _, b := range secret.Bytes() {
		sum += uint16(b)
	}
	_ = binary.Write(&body, binary.BigEndian, sum)
	data := body.Bytes()
	var raw bytes.Buffer
	raw.WriteByte(0xc5)
	if len(data) < 192 {
		raw.WriteByte(byte(len(data)))
	} else {
		raw.WriteByte(255)
		_ = binary.Write(&raw, binary.BigEndian, uint32(len(data)))
	}
	raw.Write(data)
	parsed, err := packet.Read(&raw)
	if err != nil {
		return nil, fmt.Errorf("parse legacy Ed25519 key: %w", err)
	}
	key, ok := parsed.(*packet.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("unexpected packet type %T", parsed)
	}
	return key, nil
}
func writeMPI(buf *bytes.Buffer, b []byte) {
	n := new(big.Int).SetBytes(b)
	_ = binary.Write(buf, binary.BigEndian, uint16(n.BitLen()))
	buf.Write(n.Bytes())
}

func legacyECDSAPacket(private *ecdsa.PrivateKey, created time.Time) (*packet.PrivateKey, error) {
	var oid []byte
	switch private.Curve {
	case elliptic.P256():
		oid = []byte{0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07}
	case elliptic.P384():
		oid = []byte{0x2b, 0x81, 0x04, 0x00, 0x22}
	case elliptic.P521():
		oid = []byte{0x2b, 0x81, 0x04, 0x00, 0x23}
	default:
		return nil, fmt.Errorf("unsupported EC curve")
	}
	var body bytes.Buffer
	body.WriteByte(4)
	_ = binary.Write(&body, binary.BigEndian, uint32(created.Unix()))
	body.WriteByte(19)
	body.WriteByte(byte(len(oid)))
	body.Write(oid)
	writeMPI(&body, elliptic.Marshal(private.Curve, private.X, private.Y))
	body.WriteByte(0)
	var secret bytes.Buffer
	writeMPI(&secret, private.D.Bytes())
	body.Write(secret.Bytes())
	var sum uint16
	for _, b := range secret.Bytes() {
		sum += uint16(b)
	}
	_ = binary.Write(&body, binary.BigEndian, sum)
	var raw bytes.Buffer
	raw.WriteByte(0xc5)
	data := body.Bytes()
	if len(data) < 192 {
		raw.WriteByte(byte(len(data)))
	} else {
		raw.WriteByte(255)
		_ = binary.Write(&raw, binary.BigEndian, uint32(len(data)))
	}
	raw.Write(data)
	parsed, err := packet.Read(&raw)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(*packet.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("unexpected packet type %T", parsed)
	}
	return key, nil
}

type PGPSubkey struct {
	Fingerprint string   `json:"fingerprint"`
	KeyID       string   `json:"key_id"`
	KeyType     string   `json:"key_type"`
	Purpose     string   `json:"purpose"`
	UsageFlags  []string `json:"usage_flags"`
}

type PGPIdentity struct {
	UserID           string      `json:"user_id"`
	PrimaryKey       PGPKey      `json:"primary_key"`
	Subkeys          []PGPSubkey `json:"subkeys"`
	PublicKeyBundle  string      `json:"public_key_bundle"`
	PrivateKeyBundle string      `json:"private_key_bundle"`
}

// PGPIdentityDerive attaches and binds signing, encryption and authentication
// subkeys. The primary key retains its v0 identity. Encryption uses ECDH when
// the requested signing algorithm is Ed25519 or ECDSA.
func PGPIdentityDerive(req PGPRequest, withSubkeys bool) (PGPIdentity, error) {
	var result PGPIdentity
	req.Purpose = "certify"
	primary, err := PGPKeyDerive(req)
	if err != nil {
		return result, err
	}
	result = PGPIdentity{UserID: req.Identity, PrimaryKey: primary, PublicKeyBundle: primary.PublicKeyArmored, PrivateKeyBundle: primary.PrivateKeyArmored}
	if !withSubkeys {
		return result, nil
	}
	entities, err := openpgp.ReadArmoredKeyRing(strings.NewReader(primary.PrivateKeyArmored))
	if err != nil || len(entities) != 1 {
		return PGPIdentity{}, fmt.Errorf("parse generated primary key: %v", err)
	}
	entity := entities[0]
	req.Created = time.Unix(primary.Created, 0).UTC()
	for _, item := range []struct{ purpose, label string }{{"sign", "signing"}, {"encrypt", "encryption"}, {"authenticate", "authentication"}} {
		req.Purpose = item.purpose
		var subkey *packet.PrivateKey
		keyType := req.Algorithm
		if item.purpose == "encrypt" && req.Algorithm != "rsa" {
			subkey, err = curve25519EncryptionPacket(req)
			keyType = "ecdh"
		} else {
			derived, e := PGPKeyDerive(req)
			if e != nil {
				return PGPIdentity{}, e
			}
			parsed, e := openpgp.ReadArmoredKeyRing(strings.NewReader(derived.PrivateKeyArmored))
			if e != nil || len(parsed) != 1 {
				return PGPIdentity{}, fmt.Errorf("parse generated subkey: %v", e)
			}
			subkey = parsed[0].PrivateKey
		}
		if err != nil {
			return PGPIdentity{}, err
		}
		subkey.IsSubkey = true
		binding := &packet.Signature{Version: 4, SigType: packet.SigTypeSubkeyBinding, PubKeyAlgo: entity.PrimaryKey.PubKeyAlgo, Hash: crypto.SHA256, CreationTime: time.Now().UTC(), IssuerKeyId: &entity.PrimaryKey.KeyId, FlagsValid: true}
		flags := []string{}
		switch item.purpose {
		case "sign":
			binding.FlagSign = true
			flags = []string{"Sign"}
		case "authenticate":
			binding.FlagAuthenticate = true
			flags = []string{"Authentication"}
		case "encrypt":
			binding.FlagEncryptCommunications = true
			binding.FlagEncryptStorage = true
			flags = []string{"EncryptCommunications", "EncryptStorage"}
		}
		if req.ExpiresDays > 0 {
			seconds := uint32(req.ExpiresDays * 86400)
			binding.KeyLifetimeSecs = &seconds
		}
		if item.purpose != "encrypt" {
			embedded := &packet.Signature{Version: 4, SigType: packet.SigTypePrimaryKeyBinding, PubKeyAlgo: subkey.PubKeyAlgo, Hash: crypto.SHA256, CreationTime: time.Now().UTC(), IssuerKeyId: &subkey.KeyId}
			if err = embedded.CrossSignKey(&subkey.PublicKey, entity.PrimaryKey, subkey, nil); err != nil {
				return PGPIdentity{}, fmt.Errorf("cross-sign PGP subkey: %w", err)
			}
			binding.EmbeddedSignature = embedded
		}
		if err = binding.SignKey(&subkey.PublicKey, entity.PrivateKey, nil); err != nil {
			return PGPIdentity{}, fmt.Errorf("bind PGP subkey: %w", err)
		}
		entity.Subkeys = append(entity.Subkeys, openpgp.Subkey{PublicKey: &subkey.PublicKey, PrivateKey: subkey, Sig: binding})
		fp := strings.ToUpper(hex.EncodeToString(subkey.Fingerprint))
		result.Subkeys = append(result.Subkeys, PGPSubkey{Fingerprint: fp, KeyID: fp[len(fp)-16:], KeyType: keyType, Purpose: item.label, UsageFlags: flags})
	}

	result.PublicKeyBundle, err = armorPGPEntity(entity, false)
	if err != nil {
		return PGPIdentity{}, err
	}
	result.PrivateKeyBundle, err = armorPGPEntity(entity, true)
	if err != nil {
		return PGPIdentity{}, err
	}
	return result, nil
}

func curve25519EncryptionPacket(req PGPRequest) (*packet.PrivateKey, error) {
	var secret []byte
	if req.Seed != nil {
		secret = Seed(*req.Seed, "pgp/"+req.Identity+"/encrypt/ecdh", 32)
	} else {
		secret = make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			return nil, err
		}
	}
	secret[0] &= 248
	secret[31] &= 127
	secret[31] |= 64
	key, err := ecdh.X25519().NewPrivateKey(secret)
	if err != nil {
		return nil, err
	}
	var body bytes.Buffer
	body.WriteByte(4)
	_ = binary.Write(&body, binary.BigEndian, uint32(req.Created.Unix()))
	body.WriteByte(18)
	oid := []byte{0x2b, 0x06, 0x01, 0x04, 0x01, 0x97, 0x55, 0x01, 0x05, 0x01}
	body.WriteByte(byte(len(oid)))
	body.Write(oid)
	writeMPI(&body, append([]byte{0x40}, key.PublicKey().Bytes()...))
	body.Write([]byte{3, 1, 8, 7})
	body.WriteByte(0)
	reversed := make([]byte, len(secret))
	for i, b := range secret {
		reversed[len(secret)-1-i] = b
	}
	var scalar bytes.Buffer
	writeMPI(&scalar, reversed)
	body.Write(scalar.Bytes())
	var sum uint16
	for _, b := range scalar.Bytes() {
		sum += uint16(b)
	}
	_ = binary.Write(&body, binary.BigEndian, sum)
	var raw bytes.Buffer
	raw.WriteByte(0xc5)
	data := body.Bytes()
	if len(data) < 192 {
		raw.WriteByte(byte(len(data)))
	} else {
		raw.WriteByte(255)
		_ = binary.Write(&raw, binary.BigEndian, uint32(len(data)))
	}
	raw.Write(data)
	parsed, err := packet.Read(&raw)
	if err != nil {
		return nil, fmt.Errorf("parse ECDH key: %w", err)
	}
	private, ok := parsed.(*packet.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("unexpected packet type %T", parsed)
	}
	return private, nil
}

// attachPGPEncryptionSubkey makes an EdDSA/ECDSA standalone encryption key
// usable while keeping its existing primary key and fingerprint.
func attachPGPEncryptionSubkey(result *PGPKey, req PGPRequest) error {
	entities, err := openpgp.ReadArmoredKeyRing(strings.NewReader(result.PrivateKeyArmored))
	if err != nil {
		return fmt.Errorf("parse generated primary key: %w", err)
	}
	if len(entities) != 1 {
		return fmt.Errorf("expected one generated primary key")
	}
	entity := entities[0]
	subkey, err := curve25519EncryptionPacket(req)
	if err != nil {
		return err
	}
	subkey.IsSubkey = true
	binding := &packet.Signature{Version: 4, SigType: packet.SigTypeSubkeyBinding, PubKeyAlgo: entity.PrimaryKey.PubKeyAlgo, Hash: crypto.SHA256, CreationTime: time.Now().UTC(), IssuerKeyId: &entity.PrimaryKey.KeyId, FlagsValid: true, FlagEncryptCommunications: true, FlagEncryptStorage: true}
	if req.ExpiresDays > 0 {
		seconds := uint32(req.ExpiresDays * 86400)
		binding.KeyLifetimeSecs = &seconds
	}
	if err = binding.SignKey(&subkey.PublicKey, entity.PrivateKey, nil); err != nil {
		return fmt.Errorf("bind encryption subkey: %w", err)
	}
	entity.Subkeys = append(entity.Subkeys, openpgp.Subkey{PublicKey: &subkey.PublicKey, PrivateKey: subkey, Sig: binding})

	result.PublicKeyArmored, err = armorPGPEntity(entity, false)
	if err != nil {
		return err
	}
	result.PrivateKeyArmored, err = armorPGPEntity(entity, true)
	return err
}

func armorPGPEntity(entity *openpgp.Entity, private bool) (string, error) {
	var out bytes.Buffer
	kind := "PGP PUBLIC KEY BLOCK"
	if private {
		kind = "PGP PRIVATE KEY BLOCK"
	}
	w, err := armor.Encode(&out, kind, nil)
	if err != nil {
		return "", err
	}
	if private {
		err = entity.SerializePrivateWithoutSigning(w, nil)
	} else {
		err = entity.Serialize(w)
	}
	if err != nil {
		return "", err
	}
	if err = w.Close(); err != nil {
		return "", err
	}
	return out.String(), nil
}
