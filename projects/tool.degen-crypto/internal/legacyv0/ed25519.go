package legacyv0

import "crypto/ed25519"

// Ed25519SSH derives the legacy v0 key material. OpenSSH serialization uses
// random check bytes, so compatibility is defined by the key, not PEM bytes.
func Ed25519SSH(phrase, hostname string) (SSHKey, error) {
	private := ed25519.NewKeyFromSeed(Seed(phrase, "asym/ed25519", ed25519.SeedSize))
	return serializeSSH(private, private.Public(), hostname, "ed25519", "Ed25519")
}
