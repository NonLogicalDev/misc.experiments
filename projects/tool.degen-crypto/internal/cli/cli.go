// Package cli adapts command-line input and JSON output to the legacy backend.
package cli

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"strconv"
	"strings"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.degen-crypto/internal/legacyv0"
	"golang.org/x/term"
)

type optionalString struct {
	value string
	set   bool
}

func (o *optionalString) String() string         { return o.value }
func (o *optionalString) Set(value string) error { o.value = value; o.set = true; return nil }

type options struct {
	seed               optionalString
	prefix, suffix     string
	pretty, quiet, all bool
	hostname           string
}

// Run handles command-line invocation and reports unsupported commands explicitly.
func Run(args []string, in *os.File, out, errOut io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(errOut, "usage: degen-crypto <command> [options]")
		return 2
	}
	if args[0] == "--help" || args[0] == "-h" {
		fmt.Fprintln(out, "Usage: degen-crypto <command> [options]\n\nCommands: derive-ssh-key, derive-ssh-cert, bundle-ssh-ca, derive-passwd-set, derive-pgp-key, derive-pgp-identity, derive-x509, bundle-ca")
		return 0
	}
	command := args[0]
	if command == "bundle-ca" || command == "bundle-ssh-ca" || command == "derive-x509" || command == "derive-ssh-cert" {
		return runCertificate(command, args[1:], in, out, errOut)
	}
	if command == "derive-pgp-key" || command == "derive-pgp-identity" {
		return runPGP(command, args[1:], in, out, errOut)
	}
	if command != "derive-ssh-key" && command != "derive-passwd-set" {
		fmt.Fprintln(errOut, "unsupported command in Go migration:", command)
		return 2
	}
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	fs.SetOutput(errOut)
	var o options
	fs.Var(&o.seed, "seed", "Seed source")
	fs.Var(&o.seed, "s", "Seed source")
	fs.StringVar(&o.prefix, "seed-prefix", "", "Seed prefix")
	fs.StringVar(&o.suffix, "seed-suffix", "", "Seed suffix")
	fs.BoolVar(&o.pretty, "pretty", false, "Pretty JSON")
	fs.BoolVar(&o.pretty, "p", false, "Pretty JSON")
	if command == "derive-ssh-key" {
		fs.StringVar(&o.hostname, "hostname", "", "SSH hostname")
		fs.StringVar(&o.hostname, "h", "", "SSH hostname")
		fs.BoolVar(&o.all, "all-types", false, "All SSH key types")
		fs.BoolVar(&o.all, "a", false, "All SSH key types")
	} else {
		fs.BoolVar(&o.quiet, "quiet", false, "Minimal metadata")
		fs.BoolVar(&o.quiet, "q", false, "Minimal metadata")
	}
	if err := fs.Parse(args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintln(errOut, "unexpected positional arguments")
		return 2
	}
	var password string
	if command == "derive-passwd-set" {
		var err error
		password, err = readPassword(in, errOut)
		if err != nil {
			fmt.Fprintln(errOut, err)
			return 1
		}
	}
	var seed *string
	if o.seed.set {
		value, err := readInput(o.seed.value, in, errOut)
		if err != nil {
			fmt.Fprintln(errOut, "Error loading seed phrase:", err)
			return 1
		}
		value = o.prefix + strings.TrimSpace(value) + o.suffix
		seed = &value
	} else if o.prefix != "" || o.suffix != "" {
		fmt.Fprintln(errOut, "seed phrase is required when prefix or suffix is set")
		return 1
	}
	var result any
	var metadata map[string]any
	if command == "derive-ssh-key" {
		if o.hostname == "" {
			fmt.Fprintln(errOut, "hostname is required")
			return 2
		}
		keys, err := legacyv0.SSHKeys(seed, o.hostname, o.all)
		if err != nil {
			fmt.Fprintln(errOut, "SSH key generation failed:", err)
			return 1
		}
		result = map[string]any{"hostname": o.hostname, "keys": keys}
		metadata = sshMetadata(seed, o)
	} else {
		hashes, err := legacyv0.PasswordHashes(password, seed)
		if err != nil {
			fmt.Fprintln(errOut, "password hash generation failed:", err)
			return 1
		}
		result = map[string]any{"hashes": hashes}
		metadata = passwordMetadata(seed, o)
	}
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	if o.pretty {
		encoder.SetIndent("", "  ")
	}
	if err := encoder.Encode(map[string]any{"result": result, "_metadata": metadata}); err != nil {
		fmt.Fprintln(errOut, "writing output failed")
		return 1
	}
	return 0
}

func readInput(source string, in *os.File, errOut io.Writer) (string, error) {
	switch {
	case strings.HasPrefix(source, "\\"):
		return source[1:], nil
	case source == "-":
		b, err := io.ReadAll(in)
		return string(b), err
	case strings.HasPrefix(source, "@"):
		if len(source) == 1 {
			return "", errors.New("missing file path")
		}
		b, err := os.ReadFile(source[1:])
		return string(b), err
	case strings.HasPrefix(source, "env:"):
		value, ok := os.LookupEnv(source[4:])
		if !ok {
			return "", errors.New("seed environment variable is not set")
		}
		return value, nil
	case strings.HasPrefix(source, "fd:"):
		n, err := strconv.Atoi(source[3:])
		if err != nil || n < 0 {
			return "", errors.New("invalid seed file descriptor")
		}
		return readDescriptor(n)
	case strings.HasPrefix(source, "prompt:"):
		label := strings.TrimPrefix(source, "prompt:")
		if label == "" {
			label = "seed phrase"
		}
		return prompt(in, errOut, "Enter "+label+": ")
	default:
		return source, nil
	}
}
func prompt(in *os.File, out io.Writer, label string) (string, error) {
	if !term.IsTerminal(int(in.Fd())) {
		return "", errors.New("interactive input requires a terminal")
	}
	fmt.Fprint(out, label)
	value, err := term.ReadPassword(int(in.Fd()))
	fmt.Fprintln(out)
	if err != nil {
		return "", errors.New("cannot read interactive input")
	}
	return string(value), nil
}
func readPassword(in *os.File, errOut io.Writer) (string, error) {
	if !term.IsTerminal(int(in.Fd())) {
		b, err := io.ReadAll(in)
		if err != nil {
			return "", errors.New("cannot read password")
		}
		password := strings.TrimSpace(string(b))
		if password == "" {
			return "", errors.New("no password provided on stdin")
		}
		return password, nil
	}
	first, err := prompt(in, errOut, "Enter password: ")
	if err != nil {
		return "", err
	}
	if first == "" {
		return "", errors.New("password cannot be empty")
	}
	second, err := prompt(in, errOut, "Confirm password: ")
	if err != nil {
		return "", err
	}
	if first != second {
		return "", errors.New("passwords do not match")
	}
	return first, nil
}
func fingerprint(seed string) string {
	sum := sha256.Sum256([]byte(seed))
	return hex.EncodeToString(sum[:])
}
func sshMetadata(seed *string, o options) map[string]any {
	m := map[string]any{"derivation_method": "system-random", "iterations": 0, "seed_prefix": o.prefix, "seed_suffix": o.suffix}
	if seed != nil {
		m["derivation_method"] = "PBKDF2-HMAC-SHA512"
		m["iterations"] = 2048
		m["seed_fingerprint_sha256"] = fingerprint(*seed)
		m["seed_entropy"] = entropy(*seed)
	}
	return m
}
func passwordMetadata(seed *string, o options) map[string]any {
	m := map[string]any{"deterministic": seed != nil}
	if o.quiet {
		if seed != nil && *seed != "" {
			m["seed_used"] = true
			m["seed_fingerprint_sha256"] = fingerprint(*seed)
			m["seed_prefix"] = o.prefix
			m["seed_suffix"] = o.suffix
		}
		return m
	}
	m["note"] = nil
	m["seed_fingerprint_sha256"] = nil
	m["seed_prefix"] = o.prefix
	m["seed_suffix"] = o.suffix
	m["derivation"] = nil
	m["seed_entropy"] = nil
	if seed != nil {
		m["seed_fingerprint_sha256"] = fingerprint(*seed)
		if *seed != "" {
			m["note"] = "Hashes generated with deterministic salt - same password and seed will always produce same hashes"
			m["derivation"] = map[string]any{"method": "PBKDF2-HMAC-SHA512", "iterations": 2048}
			m["seed_entropy"] = entropy(*seed)
		}
	}
	return m
}
func entropy(value string) map[string]any {
	runes := []rune(value)
	if len(runes) == 0 {
		return map[string]any{"length": 0, "shannon_entropy_bits": 0, "min_entropy_bits": 0, "relative_entropy": 0, "estimated_strength_bits": 0, "quality": "empty"}
	}
	counts := map[rune]int{}
	for _, r := range runes {
		counts[r]++
	}
	var shannon, max float64
	for _, count := range counts {
		p := float64(count) / float64(len(runes))
		shannon -= p * math.Log2(p)
		if p > max {
			max = p
		}
	}
	rel := math.Min(shannon/math.Log2(95), 1)
	quality := "poor"
	switch {
	case rel >= .8:
		quality = "excellent"
	case rel >= .6:
		quality = "good"
	case rel >= .4:
		quality = "fair"
	case rel >= .2:
		quality = "weak"
	}
	round := func(v float64, n int) float64 { scale := math.Pow10(n); return math.RoundToEven(v*scale) / scale }
	return map[string]any{"length": len(runes), "shannon_entropy_bits": round(shannon, 2), "min_entropy_bits": round(-math.Log2(max), 2), "relative_entropy": round(rel, 4), "estimated_strength_bits": round(shannon*float64(len(runes)), 2), "quality": quality}
}
