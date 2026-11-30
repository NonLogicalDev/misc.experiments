package main

import (
	"os"

	"github.com/NonLogicalDev/misc.experiments/projects/tool.degen-crypto/internal/cli"
)

func main() { os.Exit(cli.Run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr)) }
