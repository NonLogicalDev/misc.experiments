# Register an artifact server at runtime

[provider.py](provider.py) serves one file or one stored ZIP or USDZ entry. It can start and stop while SphereDim is running. This example needs Python 3.10 or later on Linux or macOS.

Run the commands from `projects/tool.spheredim-v2` after [initializing the walk demo](../../README.md#open-the-scene). Stop the demo viewer if it still occupies port 5189.

1. Create a private registration token once, then start SphereDim. Keep the token outside the project and reuse it when restarting the server.

   ```sh
   (umask 077 && openssl rand -hex 32 > .local/artifact-token)
   .local/bin/spheredim serve .local/demo --artifact-token-file .local/artifact-token
   ```

2. In another terminal, register the sample point cloud as `walk-data`. The project ID is `walk`, from [project.proto.json](../walk/project.proto.json).

   ```sh
   python3 examples/resources/provider.py walk examples/walk/points.ply \
     --server http://127.0.0.1:5189 --token-file .local/artifact-token --name walk-data
   ```

3. In a third terminal, discover registered names, calculate the number of 4 KiB chunks and read the first 21 bytes.

   ```sh
   api=http://127.0.0.1:5189/projects/walk/api
   curl -sS "$api/artifact-servers"
   curl -sS "$api/resources/walk-data/summary.json?chunk=4096"
   curl -i --range 0-20 "$api/resources/walk-data/data"
   ```

Expect `["walk-data"]`, a summary with 61,361 bytes and 15 chunks, and a `206 Partial Content` response containing the first two PLY header lines. The token controls registration. Anyone who can reach the project can read the published data.

The provider listens on an automatically chosen loopback port and renews its registration every 10 seconds for a 30-second lease. Press Ctrl+C to unregister. If the process crashes, its registration expires. If another process owns the name, choose a different `--name`.

To serve a single uncompressed entry, replace `examples/walk/points.ply` in step 2 with `/path/to/scene.usdz --entry meshes/house.usdc`, using your archive and entry names. Byte ranges start at the entry’s first byte. Without `--entry`, the provider serves the entire file.
