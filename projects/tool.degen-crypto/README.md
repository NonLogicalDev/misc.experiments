# degen-crypto

Cryptographic tools for deterministic key and certificate generation, designed for infrastructure automation.

## Features

- **Password Management**: Generate deterministic password hashes for htpasswd, Traefik, and other systems
- **SSH Key Management**: Deterministic SSH keypair generation and certificate signing
- **X.509 Certificates**: Generate deterministic X.509 keys and certificates
- **CA Bundling**: Bundle CA certificates and keys into portable JSON format

## Installation

The Go implementation requires Go 1.26 or newer. From this project directory:

```sh
go install ./cmd/degen-crypto
degen-crypto --help
```

The Nix package in `default.nix` accepts a Nixpkgs `pkgs` argument and runs the Go test suite. Infrastructure continues to use its existing Python provider until the Go source is pinned and its deployment integration is verified.

## Usage

Run `degen-crypto --help` to see available commands.

### Available Commands

- `derive-passwd-set` - Generate password hashes for htpasswd, Traefik, etc.
- `derive-ssh-key` - Generate SSH keypairs using optional deterministic derivation
- `derive-ssh-cert` - Generate SSH certificates with optional deterministic derivation
- `derive-x509` - Generate deterministic X.509 keys and certificates
- `bundle-ca` - Bundle CA certificate and private key into JSON format
- `bundle-ssh-ca` - Bundle SSH CA private and public keys into JSON format
- `derive-pgp-key` - Generate a PGP key for a specific identity and purpose
- `derive-pgp-identity` - Generate a PGP identity and optional subkeys

PGP identity bundles generated with `--with-subkeys` include bound signing, authentication, and encryption subkeys. For an encryption-purpose Ed25519 or ECDSA key, the bundle retains the legacy primary key and includes a bound Curve25519 ECDH encryption subkey. This corrects the legacy output, which did not provide usable encryption subkeys; the encryption subkey fingerprint therefore differs.

## Development

```sh
go test ./...
go test -race ./...
GOOS=wasip1 GOARCH=wasm CGO_ENABLED=0 go build -o degen-crypto.wasm ./cmd/degen-crypto
```

The WASI command is a compilation check; it does not establish support for every runtime or interactive input mode. Compatibility tests use synthetic fixtures, including the established v0 SSH key derivation. The optional cross-provider tests require `DEGEN_PYTHON` and `DEGEN_LEGACY_DIR` to identify an existing legacy Python environment and source tree; they do not use production secrets.

## License

MIT. The compatibility implementation includes portions derived from PyCryptodome; see `LICENSES/PyCryptodome.txt`.
