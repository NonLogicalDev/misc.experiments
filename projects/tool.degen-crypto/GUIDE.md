# degen-crypto command guide

All commands write a JSON object with `result` and `_metadata` to stdout. Use `--pretty` for readable JSON and `<command> --help` for its options. Results can contain private keys, password hashes, and CA material; protect output files and avoid sending them to logs. These examples use placeholder seed files and identities.

## Seed input

Commands accepting `--seed` support `@path` for a file, `env:NAME` for an environment variable, `fd:N` for a file descriptor, `-` for stdin, and `prompt:label` for a hidden terminal prompt. A leading backslash treats the remainder as a literal, including a string beginning with `@`. A bare value is also a literal; avoid placing real seed phrases in command arguments or shell history. Without `--seed`, key generation uses random input.

`--seed-prefix` and `--seed-suffix` modify the supplied seed and require `--seed`. Changing the seed, context, hostname, identity, algorithm, or key size can change the resulting key. Back up the seed and the settings needed to reproduce a key. A seed file's surrounding whitespace is trimmed.

## SSH keys

```sh
umask 077
degen-crypto derive-ssh-key --hostname host.example --seed @seed.txt --all-types --pretty > ssh-keys.json
jq -r '.result.keys.ed25519.public_key' ssh-keys.json
```

The default produces an Ed25519 key. `--all-types` also produces RSA, ECDSA, and DSA keys. The output includes private key material; DSA support may be disabled by modern SSH software.

## Password hashes

```sh
umask 077
printf '%s' 'example password' | degen-crypto derive-passwd-set --seed @seed.txt --pretty > password-hashes.json
```

Without piped input, the command prompts twice on a terminal. It reads the password from stdin before reading the seed, so do not use `--seed -` when stdin supplies the password. Use a seed file, environment variable, or separate descriptor instead. The result includes an `nt_hash` for Samba and multiple password hash formats under `.result.hashes`.

## PGP keys

```sh
umask 077
degen-crypto derive-pgp-key --identity 'Example <example@example.test>' --seed @seed.txt --purpose sign --pretty > pgp-key.json
degen-crypto derive-pgp-identity --name Example --email example@example.test --seed @seed.txt --with-subkeys --pretty > pgp-identity.json
```

`--key-spec` accepts `ed25519`, `rsa:2048`, `rsa:4096`, and `ecdsa:secp256r1`, `ecdsa:secp384r1`, and `ecdsa:secp521r1`. `--purpose` selects `sign`, `encrypt`, or `authenticate`. Identity bundles with `--with-subkeys` contain bound signing, authentication, and encryption subkeys. Ed25519 and ECDSA encryption bundles retain the primary key and use an ECDH encryption subkey. `--created-date`, `--expires-date`, and `--expires-days` control dates; key creation time affects a PGP fingerprint, so provide a fixed creation date when reproducibility matters.

## Certificates and CA bundles

`bundle-ssh-ca` reads an SSH private key with `--private-key` and optionally its public key with `--public-key`. `bundle-ca` reads an X.509 certificate and private key with `--cert` and `--key`. Both write a JSON envelope that can be passed by file to `--sign-with @bundle.json`.

```sh
umask 077
degen-crypto bundle-ssh-ca --private-key ssh-ca.key --pretty > ssh-ca.json
degen-crypto derive-ssh-cert --hostname alice --cert-type user --principals alice --seed @seed.txt --sign-with @ssh-ca.json --pretty > alice-cert.json

degen-crypto bundle-ca --cert ca.crt --key ca.key --pretty > ca.json
degen-crypto derive-x509 --hostname host.example --key-type ec256 --seed @seed.txt --sign-with @ca.json --san-dns host.example --server-auth --pretty > host-cert.json
```

SSH certificate options include repeated `--principals`, `--valid-days`, `--valid-from`, and `--valid-to`. X.509 options include repeated `--san-dns` and `--san-ip`, `--validity-days`, `--not-valid-before`, `--not-valid-after`, and `--is-ca`. Absolute dates accept Unix timestamps and ISO 8601 timestamps. Validity dates are distinct from deterministic key derivation; set them explicitly when a repeatable certificate validity window is required.
