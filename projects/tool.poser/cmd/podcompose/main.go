package main

import (
	"flag"
	"fmt"
	"os"
	"poser.local/tool.poser/podcompose"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "podcompose:", err)
		os.Exit(1)
	}
}
func run() error {
	flag.Usage = func() {
		fmt.Fprintln(flag.CommandLine.Output(), "Usage: podcompose [podcompose.yaml|-]\nTranslate a pod manifest to Compose on stdout.")
		flag.PrintDefaults()
	}
	flag.Parse()
	if flag.NArg() > 1 {
		return fmt.Errorf("expected at most one input file")
	}
	in := os.Stdin
	if flag.NArg() == 1 && flag.Arg(0) != "-" {
		var err error
		in, err = os.Open(flag.Arg(0))
		if err != nil {
			return err
		}
		defer in.Close()
	}
	return podcompose.Translate(in, os.Stdout)
}
