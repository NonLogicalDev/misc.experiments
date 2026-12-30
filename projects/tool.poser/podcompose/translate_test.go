package podcompose

import (
	"bytes"
	"gopkg.in/yaml.v3"
	"strings"
	"testing"
)

func translate(t *testing.T, input string) map[string]interface{} {
	t.Helper()
	var out bytes.Buffer
	if err := Translate(strings.NewReader(input), &out); err != nil {
		t.Fatal(err)
	}
	var v map[string]interface{}
	if err := yaml.Unmarshal(out.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	return v
}
func TestPodTranslation(t *testing.T) {
	result := translate(t, `name: photos
services:
  proxy:
    image: proxy:${TAG}
networks:
  front: {}
  back: {internal: true}
volumes:
  data: {}
pods:
  web:
    sandbox:
      image: example/pause:1
    networks: [front, back]
    ports: ["8080:80"]
    containers:
      app:
        image: example/app:${TAG}
        environment:
          MESSAGE: ${MESSAGE:-hello}
      sidecar:
        image: example/metrics
        depends_on: [proxy]
`)
	services := result["services"].(map[string]interface{})
	if len(services) != 4 {
		t.Fatalf("services: %#v", services)
	}
	a := services["web--sandbox"].(map[string]interface{})
	if a["image"] != "example/pause:1" {
		t.Fatal(a)
	}
	app := services["web--app"].(map[string]interface{})
	if app["network_mode"] != "service:web--sandbox" || app["image"] != "example/app:${TAG}" {
		t.Fatal(app)
	}
	side := services["web--sidecar"].(map[string]interface{})
	d := side["depends_on"].([]interface{})
	if len(d) != 2 || d[0] != "proxy" || d[1] != "web--sandbox" {
		t.Fatal(d)
	}
	if _, ok := result["pods"]; ok {
		t.Fatal("extension leaked into compose")
	}
	if result["networks"] == nil || result["volumes"] == nil {
		t.Fatal("compose resources lost")
	}
}
func TestRejectAmbiguousConfig(t *testing.T) {
	cases := []string{
		`pods: {p: {sandbox: {image: ""}, containers: {a: {image: x}}}}`,
		`pods: {p: {sandbox: {image: pause}, containers: {a: {image: x, ports: ["80:80"]}}}}`,
		`services: {p--sandbox: {image: x}}
pods: {p: {sandbox: {image: pause}, containers: {a: {image: x}}}}`,
		`pods: {p: {sandbox: {image: pause}, containers: {a: {image: x, scale: 2}}}}`,
		`pods: {p: {sandbox: {image: pause}, containers: {a: {image: x, dns: 8.8.8.8}}}}`,
	}
	for _, input := range cases {
		var out bytes.Buffer
		if err := Translate(strings.NewReader(input), &out); err == nil {
			t.Errorf("expected error: %s", input)
		}
		if out.Len() != 0 {
			t.Error("invalid input produced output")
		}
	}
}
func TestDependsOnMapping(t *testing.T) {
	r := translate(t, `pods: {p: {sandbox: {image: pause}, containers: {a: {image: x, depends_on: {db: {condition: service_healthy}}}}}}`)
	s := r["services"].(map[string]interface{})["p--a"].(map[string]interface{})
	deps := s["depends_on"].(map[string]interface{})
	if deps["db"] == nil || deps["p--sandbox"] == nil {
		t.Fatal(deps)
	}
}

func TestDefaultSandboxImage(t *testing.T) {
	r := translate(t, `pods: {p: {containers: {app: {image: hello}}}}`)
	s := r["services"].(map[string]interface{})["p--sandbox"].(map[string]interface{})
	if s["image"] != "registry.k8s.io/pause:3.10" {
		t.Fatal(s)
	}
}

func TestRejectYAMLAlias(t *testing.T) {
	input := "x-shared: &shared {image: app}\npods: {p: {containers: {app: *shared}}}\n"
	var out bytes.Buffer
	err := Translate(strings.NewReader(input), &out)
	if err == nil || !strings.Contains(err.Error(), "YAML aliases are not supported") {
		t.Fatalf("expected alias error, got %v", err)
	}
	if out.Len() != 0 {
		t.Fatal("error produced output")
	}
}
