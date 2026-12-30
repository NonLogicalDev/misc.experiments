//go:build ignore

// Run from this directory with go run build.go [build|generate|test].
package main

import (
	"log"
	"os"
	"os/exec"
	"path/filepath"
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
	for _, dir := range []string{"bin", "gen"} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			log.Fatal(err)
		}
	}
	bin, err := filepath.Abs("bin")
	if err != nil {
		log.Fatal(err)
	}
	run("go", "build", "-o", bin+"/", "google.golang.org/protobuf/cmd/protoc-gen-go", "connectrpc.com/connect/cmd/protoc-gen-connect-go")
	run("uv", "run", "--no-project", "--python", "3.12", "--with", "grpcio-tools==1.76.0", "python", "-B", "-m", "grpc_tools.protoc", "-Iproto",
		"--plugin=protoc-gen-go="+filepath.Join(bin, "protoc-gen-go"), "--go_out=gen", "--go_opt=paths=source_relative",
		"--plugin=protoc-gen-connect-go="+filepath.Join(bin, "protoc-gen-connect-go"), "--connect-go_out=gen", "--connect-go_opt=paths=source_relative",
		"--python_out=gen", "proto/spheredim/files/v1/files.proto")
	if action == "generate" {
		return
	}
	run("go", "build", "-o", "bin/artifact-files", "./cmd/artifact-files")
	if action == "test" {
		run("go", "vet", "./...")
		run("go", "test", "-race", "-count=1", "./...")
	}
}
