//go:build ignore

// Generate bindings for the Python service with go run build.go [generate|test].
package main

import (
	"log"
	"os"
	"os/exec"
)

func run(name string, args ...string) {
	cmd := exec.Command(name, args...)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		log.Fatal(err)
	}
}

func main() {
	action := "build"
	if len(os.Args) > 1 {
		action = os.Args[1]
	}
	if len(os.Args) > 2 || (action != "generate" && action != "build" && action != "test") {
		log.Fatal("expected build, generate or test")
	}
	run("uv", "sync", "--locked", "--python", "3.12")
	run("uv", "run", "--no-sync", "python", "-B", "-m", "grpc_tools.protoc", "-Iproto", "--python_out=src", "--connect-python_out=src", "proto/artifact_usd/v1/usd.proto")
	if action == "test" {
		run("uv", "run", "--no-sync", "python", "-B", "-m", "unittest", "-v")
	}
}
