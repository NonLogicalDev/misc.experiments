package legacyv0

import (
	"bytes"
	"io"
	"strings"
	"testing"

	"github.com/ProtonMail/go-crypto/openpgp"
)

func TestPGPFingerprintsMatchPython(t *testing.T) {
	seed := "synthetic seed"
	cases := []struct {
		algorithm, curve string
		bits             int
		fingerprint      string
	}{
		{"ed25519", "", 0, "41C1D8AD5D7E52C707C07A3CEE378AA3C186A661"},
		{"ecdsa", "secp256r1", 0, "D42E420CAD2BAFFA7FC712E8C7C757A885C96D4C"},
		{"ecdsa", "secp384r1", 0, "F862422A052AE469227F106C438206945D21A799"},
		{"ecdsa", "secp521r1", 0, "A148A35902BB3A87D6B8BA91178ADE4C19D9BA28"},
		{"rsa", "", 1024, "11EC0C6514B3BC646FC03227791CE7DC2B35318E"},
	}
	for _, c := range cases {
		t.Run(c.algorithm+c.curve, func(t *testing.T) {
			got, err := PGPKeyDerive(PGPRequest{Seed: &seed, Identity: "Example <example@example.test>", Algorithm: c.algorithm, Curve: c.curve, Bits: c.bits, Purpose: "sign"})
			if err != nil {
				t.Fatal(err)
			}
			if got.Fingerprint != c.fingerprint {
				t.Fatalf("fingerprint: got %s want %s", got.Fingerprint, c.fingerprint)
			}
			entities, err := openpgp.ReadArmoredKeyRing(strings.NewReader(got.PrivateKeyArmored))
			if err != nil {
				t.Fatal(err)
			}
			if len(entities) != 1 {
				t.Fatal("expected one identity")
			}
			for _, id := range entities[0].Identities {
				if err := entities[0].PrimaryKey.VerifyUserIdSignature(id.UserId.Id, entities[0].PrimaryKey, id.SelfSignature); err != nil {
					t.Fatalf("invalid self-signature: %v", err)
				}
			}
		})
	}
}

func TestPGPIdentityMatchesPython(t *testing.T) {
	seed := "synthetic seed"
	result, err := PGPIdentityDerive(PGPRequest{Seed: &seed, Identity: "Example <example@example.test>", Algorithm: "ed25519", ExpiresDays: 42}, true)
	if err != nil {
		t.Fatal(err)
	}
	if result.PrimaryKey.Fingerprint != "9C6A9729BC704441BEA1DE596E6F24F56857EE7E" {
		t.Fatalf("primary fingerprint: %s", result.PrimaryKey.Fingerprint)
	}
	want := []string{"41C1D8AD5D7E52C707C07A3CEE378AA3C186A661", "", "D48ACAB9C3C5EA9ECB875778EF4653AACCAD89EE"}
	if len(result.Subkeys) != len(want) {
		t.Fatalf("got %d subkeys", len(result.Subkeys))
	}
	for i, f := range want {
		if f != "" && result.Subkeys[i].Fingerprint != f {
			t.Errorf("subkey %d fingerprint %s", i, result.Subkeys[i].Fingerprint)
		}
	}
	if result.PrimaryKey.Expires == nil || *result.PrimaryKey.Expires != 1577836800+42*86400 {
		t.Fatalf("expiration: %v", result.PrimaryKey.Expires)
	}
	entities, err := openpgp.ReadArmoredKeyRing(strings.NewReader(result.PublicKeyBundle))
	if err != nil {
		t.Fatal(err)
	}
	if len(entities) != 1 || len(entities[0].Subkeys) != 3 {
		t.Fatal("bundle must contain all three bound subkeys")
	}
}

func TestPGPSubkeysEncryptAndSign(t *testing.T) {
	seed := "synthetic seed"
	result, err := PGPIdentityDerive(PGPRequest{Seed: &seed, Identity: "Example <example@example.test>", Algorithm: "ed25519"}, true)
	if err != nil {
		t.Fatal(err)
	}
	public, err := openpgp.ReadArmoredKeyRing(strings.NewReader(result.PublicKeyBundle))
	if err != nil {
		t.Fatal(err)
	}
	private, err := openpgp.ReadArmoredKeyRing(strings.NewReader(result.PrivateKeyBundle))
	if err != nil {
		t.Fatal(err)
	}
	if len(public) != 1 || len(private) != 1 || len(public[0].Subkeys) != 3 || len(private[0].Subkeys) != 3 {
		t.Fatal("missing subkeys")
	}
	if result.Subkeys[1].KeyType != "ecdh" {
		t.Fatalf("encryption type %q", result.Subkeys[1].KeyType)
	}
	for i, sub := range public[0].Subkeys {
		if err := public[0].PrimaryKey.VerifyKeySignature(sub.PublicKey, sub.Sig); err != nil {
			t.Fatalf("subkey %d binding: %v", i, err)
		}
		if i != 1 && sub.Sig.EmbeddedSignature == nil {
			t.Fatalf("subkey %d missing cross-signature", i)
		}
	}
	var encrypted bytes.Buffer
	w, err := openpgp.Encrypt(&encrypted, public, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = w.Write([]byte("synthetic message")); err != nil {
		t.Fatal(err)
	}
	if err = w.Close(); err != nil {
		t.Fatal(err)
	}
	message, err := openpgp.ReadMessage(bytes.NewReader(encrypted.Bytes()), private, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := io.ReadAll(message.UnverifiedBody)
	if err != nil {
		t.Fatal(err)
	}
	if string(plain) != "synthetic message" {
		t.Fatalf("wrong plaintext %q", plain)
	}
	var sig bytes.Buffer
	if err := openpgp.DetachSign(&sig, private[0], strings.NewReader("synthetic message"), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := openpgp.CheckDetachedSignature(public, strings.NewReader("synthetic message"), bytes.NewReader(sig.Bytes()), nil); err != nil {
		t.Fatalf("signature: %v", err)
	}
}

func TestPGPSubkeysStableAcrossIdentities(t *testing.T) {
	seed := "synthetic seed"
	for _, req := range []PGPRequest{
		{Seed: &seed, Identity: "Example <example@example.test>", Algorithm: "ed25519"},
		{Seed: &seed, Identity: "Example <example@example.test>", Algorithm: "ecdsa", Curve: "secp256r1"},
		{Seed: &seed, Identity: "Example <example@example.test>", Algorithm: "rsa", Bits: 1024},
	} {
		t.Run(req.Algorithm, func(t *testing.T) {
			a, err := PGPIdentityDerive(req, true)
			if err != nil {
				t.Fatal(err)
			}
			b, err := PGPIdentityDerive(req, true)
			if err != nil {
				t.Fatal(err)
			}
			for i := range a.Subkeys {
				if a.Subkeys[i].Fingerprint != b.Subkeys[i].Fingerprint {
					t.Fatalf("subkey %d is not deterministic", i)
				}
			}
			if req.Algorithm == "rsa" && a.Subkeys[1].KeyType != "rsa" {
				t.Fatal("RSA encryption subkey changed type")
			}
			private, err := openpgp.ReadArmoredKeyRing(strings.NewReader(a.PrivateKeyBundle))
			if err != nil {
				t.Fatal(err)
			}
			public, err := openpgp.ReadArmoredKeyRing(strings.NewReader(a.PublicKeyBundle))
			if err != nil {
				t.Fatal(err)
			}
			var ciphertext bytes.Buffer
			writer, err := openpgp.Encrypt(&ciphertext, public, nil, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			_, _ = writer.Write([]byte("test"))
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			message, err := openpgp.ReadMessage(bytes.NewReader(ciphertext.Bytes()), private, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			plain, err := io.ReadAll(message.UnverifiedBody)
			if err != nil || string(plain) != "test" {
				t.Fatalf("decrypt: %q %v", plain, err)
			}
		})
	}
}

func TestStandalonePGPEncryptionPreservesPrimaryAndEncrypts(t *testing.T) {
	seed := "synthetic seed"
	cases := []struct {
		algorithm, curve string
		bits             int
		fingerprint      string
	}{
		{"ed25519", "", 0, "2D3DB83E59729233C8952D4C9B432E671BE8FACC"},
		{"ecdsa", "secp256r1", 0, "2B6CD7915D1C0CF13E8996A17319BFB346B136F0"},
		{"ecdsa", "secp384r1", 0, "A77DF342DFC045926967D209E237BFFA1049C072"},
		{"ecdsa", "secp521r1", 0, "CADB9F81CDF809C5365147CED7C342B6F0AE6DA7"},
		{"rsa", "", 1024, "61A4CD015B603964ADF62B24D79317A1D1C43C91"},
	}
	for _, c := range cases {
		t.Run(c.algorithm+c.curve, func(t *testing.T) {
			key, err := PGPKeyDerive(PGPRequest{Seed: &seed, Identity: "Example <example@example.test>", Algorithm: c.algorithm, Curve: c.curve, Bits: c.bits, Purpose: "encrypt"})
			if err != nil {
				t.Fatal(err)
			}
			if key.Fingerprint != c.fingerprint {
				t.Fatalf("primary fingerprint: %s", key.Fingerprint)
			}
			public, err := openpgp.ReadArmoredKeyRing(strings.NewReader(key.PublicKeyArmored))
			if err != nil {
				t.Fatal(err)
			}
			private, err := openpgp.ReadArmoredKeyRing(strings.NewReader(key.PrivateKeyArmored))
			if err != nil {
				t.Fatal(err)
			}
			if c.algorithm != "rsa" {
				if len(public[0].Subkeys) != 1 {
					t.Fatal("missing encryption subkey")
				}
				if err := public[0].PrimaryKey.VerifyKeySignature(public[0].Subkeys[0].PublicKey, public[0].Subkeys[0].Sig); err != nil {
					t.Fatal(err)
				}
			}
			var cipher bytes.Buffer
			w, err := openpgp.Encrypt(&cipher, public, nil, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			_, _ = w.Write([]byte("synthetic message"))
			if err = w.Close(); err != nil {
				t.Fatal(err)
			}
			message, err := openpgp.ReadMessage(bytes.NewReader(cipher.Bytes()), private, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			plain, err := io.ReadAll(message.UnverifiedBody)
			if err != nil || string(plain) != "synthetic message" {
				t.Fatalf("decrypt: %q %v", plain, err)
			}
		})
	}
}
