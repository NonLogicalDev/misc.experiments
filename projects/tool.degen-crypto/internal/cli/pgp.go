package cli

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.degen-crypto/internal/legacyv0"
)

func runPGP(command string, args []string, in *os.File, out, errOut io.Writer) int {
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	fs.SetOutput(errOut)
	var seedSource optionalString
	var prefix, suffix, name, email, identity, spec, purpose, createdDate, expiresDate string
	var pretty, withSubkeys bool
	var expiresDays int
	fs.Var(&seedSource, "seed", "Seed source")
	fs.Var(&seedSource, "s", "Seed source")
	fs.StringVar(&prefix, "seed-prefix", "", "Seed prefix")
	fs.StringVar(&suffix, "seed-suffix", "", "Seed suffix")
	fs.StringVar(&spec, "key-spec", "ed25519", "Key specification")
	fs.StringVar(&spec, "k", "ed25519", "Key specification")
	fs.StringVar(&createdDate, "created-date", "", "Creation time")
	fs.StringVar(&expiresDate, "expires-date", "", "Expiration time")
	fs.IntVar(&expiresDays, "expires-days", 0, "Expiration in days")
	fs.IntVar(&expiresDays, "x", 0, "Expiration in days")
	fs.BoolVar(&pretty, "pretty", false, "Pretty JSON")
	fs.BoolVar(&pretty, "p", false, "Pretty JSON")
	if command == "derive-pgp-identity" {
		fs.StringVar(&name, "name", "", "Name")
		fs.StringVar(&name, "n", "", "Name")
		fs.StringVar(&email, "email", "", "Email")
		fs.StringVar(&email, "e", "", "Email")
		fs.BoolVar(&withSubkeys, "with-subkeys", false, "Generate subkey metadata")
		fs.BoolVar(&withSubkeys, "w", false, "Generate subkey metadata")
	} else {
		fs.StringVar(&identity, "identity", "", "Identity")
		fs.StringVar(&identity, "i", "", "Identity")
		fs.StringVar(&purpose, "purpose", "sign", "Key purpose")
		fs.StringVar(&purpose, "u", "sign", "Key purpose")
	}
	if err := fs.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return 0
		}
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintln(errOut, "unexpected positional arguments")
		return 2
	}
	if command == "derive-pgp-identity" {
		if name == "" || email == "" {
			fmt.Fprintln(errOut, "name and email are required")
			return 2
		}
		identity = name + " <" + email + ">"
	} else if identity == "" {
		fmt.Fprintln(errOut, "identity is required")
		return 2
	}
	var seed *string
	if seedSource.set {
		value, err := readInput(seedSource.value, in, errOut)
		if err != nil {
			fmt.Fprintln(errOut, "Error loading seed phrase:", err)
			return 1
		}
		value = prefix + strings.TrimSpace(value) + suffix
		seed = &value
	} else if prefix != "" || suffix != "" {
		fmt.Fprintln(errOut, "seed phrase is required when prefix or suffix is set")
		return 1
	}
	req := legacyv0.PGPRequest{Seed: seed, Identity: identity, Purpose: purpose, ExpiresDays: expiresDays}
	parts := strings.Split(spec, ":")
	req.Algorithm = strings.ToLower(parts[0])
	label := ""
	switch req.Algorithm {
	case "ed25519":
		label = "Curve25519"
	case "rsa":
		req.Bits = 4096
		if len(parts) > 1 {
			n, e := strconv.Atoi(parts[1])
			if e != nil || (n != 2048 && n != 4096) {
				fmt.Fprintln(errOut, "RSA key size must be 2048 or 4096")
				return 2
			}
			req.Bits = n
		}
		label = fmt.Sprintf("%d bits", req.Bits)
	case "ecdsa":
		req.Curve = "secp256r1"
		if len(parts) > 1 {
			req.Curve = strings.ToLower(parts[1])
		}
		if req.Curve != "secp256r1" && req.Curve != "secp384r1" && req.Curve != "secp521r1" {
			fmt.Fprintln(errOut, "unsupported ECDSA curve")
			return 2
		}
		label = req.Curve
	default:
		fmt.Fprintln(errOut, "unsupported PGP key specification")
		return 2
	}
	if createdDate != "" {
		t, err := pgpTimestamp(createdDate)
		if err != nil {
			fmt.Fprintln(errOut, "invalid creation date")
			return 2
		}
		req.Created = t
	} else if seed == nil {
		req.Created = time.Now().UTC()
	} else {
		req.Created = time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	}
	if expiresDate != "" {
		t, err := pgpTimestamp(expiresDate)
		if err != nil {
			fmt.Fprintln(errOut, "invalid expiration date")
			return 2
		}
		delta := t.Sub(req.Created)
		if delta < 0 {
			fmt.Fprintln(errOut, "expiration date must follow creation date")
			return 2
		}
		req.ExpiresDays = int(delta.Hours() / 24)
	}
	var result any
	if command == "derive-pgp-identity" {
		v, err := legacyv0.PGPIdentityDerive(req, withSubkeys)
		if err != nil {
			fmt.Fprintln(errOut, "PGP identity generation failed:", err)
			return 1
		}
		v.PrimaryKey.KeySize = label
		result = v
	} else {
		v, err := legacyv0.PGPKeyDerive(req)
		if err != nil {
			fmt.Fprintln(errOut, "PGP key generation failed:", err)
			return 1
		}
		v.KeySize = label
		result = map[string]any{"key_info": v}
	}
	metadata := map[string]any{"derivation_method": "Random", "iterations": 0, "deterministic": seed != nil, "seed_fingerprint_sha256": nil, "seed_prefix": prefix, "seed_suffix": suffix, "seed_entropy": nil}
	if seed != nil {
		metadata["derivation_method"] = "PBKDF2-HMAC-SHA512"
		metadata["iterations"] = 2048
		metadata["seed_fingerprint_sha256"] = fingerprint(*seed)
		if *seed != "" {
			metadata["seed_entropy"] = entropy(*seed)
		}
	}
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	if pretty {
		encoder.SetIndent("", "  ")
	}
	if err := encoder.Encode(map[string]any{"result": result, "_metadata": metadata}); err != nil {
		fmt.Fprintln(errOut, "writing output failed")
		return 1
	}
	return 0
}

func pgpTimestamp(value string) (time.Time, error) {
	if epoch, err := strconv.ParseFloat(value, 64); err == nil {
		seconds := int64(epoch)
		return time.Unix(seconds, int64((epoch-float64(seconds))*1e9)).UTC(), nil
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, value); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("invalid timestamp")
}
