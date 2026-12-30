# poser: podcompose prototype

`podcompose` translates a pod-oriented YAML document into a standard Docker Compose document. It does not deploy, watch Git, or reconcile runtime state. This is an experimental format; compatibility and lifecycle behavior require evaluation with a real Compose runtime.

```sh
go run ./cmd/podcompose examples/photos.podcompose.yaml > examples/compose.yaml
# Use an explicit project directory to preserve relative paths:
docker compose --project-directory . -f examples/compose.yaml config
```

Use an input file or `-` for stdin; output is written to stdout. The command must run where its module dependencies are available. Do not put credentials in the generated YAML. Compose performs variable interpolation, not this translator.

## Model

Normal top-level Compose keys, services, networks, volumes, secrets, configs, and extension fields pass through. Add `pods` with named entries. Each pod has:

- Networking (`networks`, `network_mode`, `ports`, `expose`, `hostname`, `domainname`, `dns`, `dns_search`, `dns_opt`, `extra_hosts`, and `mac_address`) is configured directly on the pod and mapped to its network sandbox. `networks` and `network_mode` cannot be combined.
- `sandbox.image`: optional override for the network sandbox image, which defaults to `registry.k8s.io/pause:3.10`. The sandbox must remain running for the lifetime of the pod. Choose an image compatible with the host architecture and your security requirements.
- `containers`: named Compose service definitions. Generated names are `<pod>--<container>`, and the sandbox is `<pod>--sandbox`. Collisions are errors.

Every member uses `network_mode: service:<pod>--sandbox` and depends on the sandbox. Containers in a pod share IPs, localhost, and ports; choose ports accordingly. Separate pods can join common Compose networks. Pod-level settings become sandbox service settings; the sandbox owns published ports and network attachments. Service discovery resolves the sandbox's Compose service name, not the member name; no automatic alias for the pod is installed. This is a shared network namespace, not full Kubernetes pod semantics. Network isolation is not a port-level policy.

Members cannot set network settings (`network_mode`, `networks`, `ports`, `expose`, hostname/domainname, DNS settings, `extra_hosts`, or `mac_address`) because they share a namespace. Scaling, deploy directives, and explicit container names are rejected for sandbox and member services until their semantics are designed. The translator supports one YAML document and requires explicit pod/container mappings. It passes other Compose fields through without checking every runtime constraint; run `docker compose config` and test the actual runtime.

Generated paths keep their literal values. Relative Compose paths resolve relative to the Compose project directory, not the source manifest automatically; set `--project-directory` appropriately. Keep output under the appropriate directory or explicitly set the Compose project directory. `${...}` expressions are preserved for Compose to expand.

## Lifecycle limits

A Compose sandbox is an ordinary container and is not automatically recovered as a true pod infrastructure container. Restarting or replacing it can leave a member connected to an old namespace; recreate affected members with the sandbox. Startup ordering is not readiness, and depends_on does not establish application health. YAML aliases and merge keys are rejected: moving pod definitions may otherwise leave dangling references in the generated document. This prototype does not implement atomic updates, drift detection, rollback, network policy, cross-host scheduling, or secret management. Do not treat it as a complete production reconciler.

Run `go test ./...` for focused translation checks. A real Docker Compose smoke test is still needed for network and restart behavior.
