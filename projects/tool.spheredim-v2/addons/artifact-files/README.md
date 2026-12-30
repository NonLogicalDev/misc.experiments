# SphereDim file add-on

`artifact-files` serves files, directories and ZIP members from a JSON manifest. The [artifact server](../../examples/resources) starts it on a private Unix socket. Run `go run build.go build` from this directory to build the executable.

## Serve a large compressed ZIP member

The default limit is **96 MiB per DEFLATE member**. Both its compressed size and its expanded size must fit. If a member exceeds the limit, `FileService.Inspect` lists its name and size without a download link. A direct request to `member?name=...` returns HTTP 404.

For a 112 MiB mesh, set `--max-member-size=128MiB` in the file implementation’s `argv`. For example, in the [sample server configuration](../../examples/resources/server.json) use this argument list.

```json
["../../addons/artifact-files/bin/artifact-files", "artifacts.json", "--max-member-size=128MiB"]
```

Restart the artifact server to apply the setting. Uncompressed ZIP members stream directly and have no such limit. USDZ packages still require uncompressed members.

## Budget memory

Even for a byte range, the first read of a compressed member expands and verifies the whole member before sending data. Up to two such reads can run concurrently. At 128 MiB per member, allow up to 256 MiB for those buffers in addition to the cache and other process memory.

- `--max-member-size=0` disables DEFLATE reads.
- `--cache-size` controls the separate cache of verified member data. It defaults to 128 MiB. Set it to `0` to disable caching.

Both flags accept byte counts, decimal units such as `128MB` and binary units such as `128MiB`.
