# Publish a splat and keep its metrics in the project

This example changes the colors of the [torus knot](../composition). The graph declares `resource:survey/results/{attempt}/tinted.splat` as the splat's location. The [program](process.py) writes the file into the directory served by `survey`. SphereDim keeps the metrics in the project and sends a HEAD request to verify that the server can reach the splat.

Run the commands from `projects/tool.spheredim-v2` with Python 3 and the [build tools](../../README.md#build-the-command-line-tools-and-browser-viewer). The [generator](generate.py) needs an empty or new directory for the project source, file server configuration and results.

In the first terminal, build the tools and start the viewer.

```sh
go run build.go build --plugins=models,media
go run build.go addon artifact-files
demo=.local/storage-demo
python3 examples/storage/generate.py "$demo"
.local/bin/spheredim init "$demo/source" "$demo/project"
.local/bin/spheredim-viewer "$demo/project"
```

In a second terminal, start the [artifact server](../resources) and wait for `Registered survey`. The ID must match the graph's `resource:survey/` prefix. Both processes use loopback by default.

```sh
demo=.local/storage-demo
.local/bin/spheredim-artifact-server "$demo/server.json" --id survey
```

If another example is using `survey`, stop it first. [Replacing a registration](../../docs/reference.md#register-the-proxy-with-the-project-api) changes where every project reads its `resource:survey/` paths.

In a third terminal, inspect the planned destinations and run both nodes in order. Planning works offline. The second plan needs the server URL to resolve its input. Before launching the tint program, `run` calls `ArtifactRegistry.List` to check that `survey` is registered.

```sh
project=.local/storage-demo/project
server=http://127.0.0.1:5189
.local/bin/spheredim plan "$project" storage@1/tint
.local/bin/spheredim run "$project" storage@1/tint --server "$server"
.local/bin/spheredim plan "$project" storage@1/measure --server "$server"
.local/bin/spheredim run "$project" storage@1/measure --server "$server"
```

Open [Tinted splat](http://127.0.0.1:5189/projects/storage/?graph=storage&revision=1&node=tint&tab=node-tint-0) to follow the original camera path. [Verification](http://127.0.0.1:5189/projects/storage/?graph=storage&revision=1&node=measure&tab=node-measure-0) compares the SHA-256 digest and Gaussian count of the file read through the server with the local metrics. Expect `verified: true`, 1,800 Gaussians and 57,600 bytes.

The graph's `outputs.splat.location` tells readers where to find the result. The worker gives the program the expanded URI in `SPHEREDIM_OUTPUT_LOCATIONS` and the attempt ID in `SPHEREDIM_ATTEMPT_ID`. The program uses its own directory argument to publish the file by rename. Only `metrics.json` appears in the tint command's `outputs` map.
