// Package podcompose translates a pod-oriented extension of Compose into Compose.
package podcompose

import (
	"fmt"
	"io"
	"regexp"

	"gopkg.in/yaml.v3"
)

var namePattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)

func field(n *yaml.Node, key string) *yaml.Node {
	if n == nil || n.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i < len(n.Content); i += 2 {
		if n.Content[i].Value == key {
			return n.Content[i+1]
		}
	}
	return nil
}
func remove(n *yaml.Node, key string) {
	for i := 0; i < len(n.Content); i += 2 {
		if n.Content[i].Value == key {
			n.Content = append(n.Content[:i], n.Content[i+2:]...)
			return
		}
	}
}
func set(n *yaml.Node, key string, val *yaml.Node) {
	n.Content = append(n.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}, val)
}
func str(s string) *yaml.Node { return &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: s} }
func mapping(n *yaml.Node, where string) error {
	if n == nil || n.Kind != yaml.MappingNode {
		return fmt.Errorf("%s must be a mapping", where)
	}
	seen := map[string]bool{}
	for i := 0; i < len(n.Content); i += 2 {
		k := n.Content[i]
		if k.Kind != yaml.ScalarNode || k.Tag != "!!str" {
			return fmt.Errorf("%s keys must be strings", where)
		}
		if seen[k.Value] {
			return fmt.Errorf("%s: duplicate key %q", where, k.Value)
		}
		seen[k.Value] = true
	}
	return nil
}

// rejectAliases prevents references to anchors that may disappear when the pod
// extension is moved into services. Expansion can be added once defined safely.
func rejectAliases(n *yaml.Node) error {
	if n.Kind == yaml.AliasNode {
		return fmt.Errorf("YAML aliases are not supported (line %d)", n.Line)
	}
	for _, child := range n.Content {
		if err := rejectAliases(child); err != nil {
			return err
		}
	}
	return nil
}

// podNetworkField lists settings owned by the shared network namespace.
func podNetworkField(k string) bool {
	switch k {
	case "networks", "network_mode", "ports", "expose", "hostname", "domainname", "dns", "dns_search", "dns_opt", "extra_hosts", "mac_address":
		return true
	}
	return false
}

// Translate writes a Compose document. It performs no environment interpolation
// and never starts or modifies containers.
func Translate(in io.Reader, out io.Writer) error {
	dec := yaml.NewDecoder(in)
	var doc yaml.Node
	if err := dec.Decode(&doc); err != nil {
		return fmt.Errorf("parse YAML: %w", err)
	}
	if len(doc.Content) != 1 {
		return fmt.Errorf("expected one document")
	}
	root := doc.Content[0]
	if err := rejectAliases(root); err != nil {
		return err
	}
	if err := mapping(root, "document"); err != nil {
		return err
	}
	var extra yaml.Node
	if err := dec.Decode(&extra); err != io.EOF {
		if err != nil {
			return fmt.Errorf("parse YAML: %w", err)
		}
		return fmt.Errorf("multiple YAML documents are not supported")
	}
	pods := field(root, "pods")
	if pods == nil {
		return fmt.Errorf("missing pods mapping")
	}
	if err := mapping(pods, "pods"); err != nil {
		return err
	}
	services := field(root, "services")
	if services == nil {
		services = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		set(root, "services", services)
	}
	if err := mapping(services, "services"); err != nil {
		return err
	}
	reserved := map[string]bool{}
	for i := 0; i < len(services.Content); i += 2 {
		reserved[services.Content[i].Value] = true
	}
	for i := 0; i < len(pods.Content); i += 2 {
		podName, pod := pods.Content[i].Value, pods.Content[i+1]
		if !namePattern.MatchString(podName) {
			return fmt.Errorf("pod %q: invalid name", podName)
		}
		if err := mapping(pod, "pod "+podName); err != nil {
			return err
		}
		for j := 0; j < len(pod.Content); j += 2 {
			k := pod.Content[j].Value
			if k != "sandbox" && k != "containers" && !podNetworkField(k) {
				return fmt.Errorf("pod %s: unknown field %q", podName, k)
			}
		}
		anchor := field(pod, "sandbox")
		if anchor == nil {
			anchor = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		}
		if err := mapping(anchor, "pod "+podName+" sandbox"); err != nil {
			return err
		}
		for j := 0; j < len(anchor.Content); j += 2 {
			if anchor.Content[j].Value != "image" {
				return fmt.Errorf("pod %s: sandbox only supports image; put networking on pod", podName)
			}
		}
		for j := 0; j < len(pod.Content); j += 2 {
			k := pod.Content[j].Value
			if podNetworkField(k) {
				set(anchor, k, pod.Content[j+1])
			}
		}
		if field(anchor, "network_mode") != nil && field(anchor, "networks") != nil {
			return fmt.Errorf("pod %s: networks and network_mode are mutually exclusive", podName)
		}
		img := field(anchor, "image")
		if img == nil {
			set(anchor, "image", str("registry.k8s.io/pause:3.10"))
		} else if img.Kind != yaml.ScalarNode || img.Value == "" {
			return fmt.Errorf("pod %s: sandbox.image must be a nonempty string", podName)
		}
		for _, k := range []string{"container_name", "scale", "deploy"} {
			if field(anchor, k) != nil {
				return fmt.Errorf("pod %s: sandbox.%s is not supported", podName, k)
			}
		}
		containers := field(pod, "containers")
		if err := mapping(containers, "pod "+podName+" containers"); err != nil {
			return err
		}
		if len(containers.Content) == 0 {
			return fmt.Errorf("pod %s: at least one container is required", podName)
		}
		anchorName := podName + "--sandbox"
		if reserved[anchorName] {
			return fmt.Errorf("generated service %q already exists", anchorName)
		}
		reserved[anchorName] = true
		set(services, anchorName, anchor)
		for j := 0; j < len(containers.Content); j += 2 {
			memberName, member := containers.Content[j].Value, containers.Content[j+1]
			if !namePattern.MatchString(memberName) {
				return fmt.Errorf("pod %s: invalid container name %q", podName, memberName)
			}
			if err := mapping(member, "container "+podName+"/"+memberName); err != nil {
				return err
			}
			for _, k := range []string{"network_mode", "networks", "ports", "expose", "hostname", "domainname", "dns", "dns_search", "dns_opt", "extra_hosts", "mac_address", "container_name", "scale", "deploy"} {
				if field(member, k) != nil {
					return fmt.Errorf("pod %s container %s: %s is not supported on shared-network containers; configure networking on the pod", podName, memberName, k)
				}
			}
			name := podName + "--" + memberName
			if reserved[name] {
				return fmt.Errorf("generated service %q already exists", name)
			}
			reserved[name] = true
			set(member, "network_mode", str("service:"+anchorName))
			dep := field(member, "depends_on")
			if dep == nil {
				dep = &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq"}
				set(member, "depends_on", dep)
			}
			switch dep.Kind {
			case yaml.SequenceNode:
				dep.Content = append(dep.Content, str(anchorName))
			case yaml.MappingNode:
				if field(dep, anchorName) != nil {
					return fmt.Errorf("container %s: depends_on already contains sandbox", name)
				}
				v := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
				set(v, "condition", str("service_started"))
				set(dep, anchorName, v)
			default:
				return fmt.Errorf("container %s: depends_on must be a list or mapping", name)
			}
			set(services, name, member)
		}
	}
	remove(root, "pods")
	enc := yaml.NewEncoder(out)
	enc.SetIndent(2)
	if err := enc.Encode(&doc); err != nil {
		return fmt.Errorf("encode YAML: %w", err)
	}
	return enc.Close()
}
