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
- `--cache-size` sets one memory budget for file data and verified DEFLATE members. It defaults to 128 MiB. Set it to `0` to disable caching and allow direct file transfers with `sendfile`.

Both flags accept byte counts, decimal units such as `128MB` and binary units such as `128MiB`.

## Reuse file data

HTTP and RPC requests share the same cache. The first read saves up to 256 KiB per block, stopping at the end of the file. This includes files under published directories, ZIP and USDZ indexes, and member data. A smaller budget reduces the block size. Reads larger than that reduced budget bypass the cache.

The second successful decompression of a member also saves its verified contents if they fit. The add-on evicts the least recently used data first. By default, it checks the open file’s identity, size and modification time before reusing bytes.

`FileService.GetCacheInfo` reports the budget and current usage. While the cache is enabled, two counters accumulate since startup.

- `sourceBytes` counts bytes read from source files, including prefetches and archive metadata.
- `hitBytes` counts bytes read from cached blocks and decompressed members, including reads within one request.

These counters measure file access. HTTP response sizes can differ, especially for byte ranges and compressed members. The `Cache-Status` response header indicates a hit on a decompressed member only.

## Avoid repeated metadata requests on network storage

For static files on a NAS, add `--metadata-ttl=60s` to the implementation’s `argv`. The add-on can then serve cached bytes without reopening the source file or asking the NAS for its metadata. This option is off by default and has no effect with `--cache-size=0`.

The add-on keeps up to 64 regular files named explicitly in the manifest open for the configured interval. Cache hits do not extend that interval. The manifest and files reached through a published directory still undergo their usual checks on every request.

Use atomic rename to publish replacements. Requests can see the previous file until the interval expires, even if the file was removed. An active transfer keeps its original descriptor. If a cache miss reveals a change in size or modification time from an in-place edit, the add-on drops the descriptor and stops the transfer before returning bytes from the changed file. Retry the request to read the new version.
