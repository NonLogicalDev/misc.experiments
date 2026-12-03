# Web Library POC

A single-binary Rust proof of concept for storing WACZ files on disk, indexing their first recorded page in SQLite, and replaying them through an embedded web UI.

## Current Shape

- Rust/Axum HTTPS server.
- SQLite metadata database at `<data-dir>/library.sqlite3`.
- WACZ files stored at `<data-dir>/archives/<archive-id>.wacz`.
- Multipart upload API with WACZ metadata extraction from `datapackage.json` and `pages/pages.jsonl`.
- Byte-range WACZ serving at `/api/archives/:id/file`, which ReplayWeb.page needs for efficient archive reads.
- Svelte frontend source under `frontend/src`.
- Embedded `frontend/dist` assets so the Rust binary can serve the app without a separate frontend server.

## Run

```sh
cargo run -- --data-dir ./data --bind 0.0.0.0:8443
```

Or through `just`:

```sh
just run
just run ./data 0.0.0.0:8443
```

Then open `https://127.0.0.1:8443` locally, or use the host's reachable IP
from another machine.

By default the app serves HTTPS and writes a generated local self-signed
development CA to `<data-dir>/tls/dev-ca.pem`, plus a server certificate to
`<data-dir>/tls/cert.pem` and `<data-dir>/tls/key.pem`.

ReplayWeb.page uses a Service Worker. Chrome will not register that worker
while the certificate chain is untrusted, even if you manually bypass the page
certificate warning. For proper replay on `devpod-1.test`, install the generated
development CA into the browser/OS trust store, then restart Chrome. The app has
a `Download CA` button in the header, and the same PEM is also available at
`/dev-ca.pem`:

```sh
curl -k -o web-library-dev-ca.pem https://devpod-1.test:8443/dev-ca.pem
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain web-library-dev-ca.pem
```

The `security` command is for macOS. You can also import the PEM in Keychain
Access and set it to "Always Trust".

Configuration can also come from environment variables:

```sh
WEB_LIBRARY_DATA_DIR=/var/lib/web-library \
WEB_LIBRARY_BIND=0.0.0.0:8443 \
WEB_LIBRARY_TLS_HOSTS=devpod-1.test \
WEB_LIBRARY_MAX_UPLOAD_BYTES=2147483648 \
cargo run --release
```

To use your own certificate:

```sh
WEB_LIBRARY_TLS_CERT_PATH=/path/to/cert.pem \
WEB_LIBRARY_TLS_KEY_PATH=/path/to/key.pem \
cargo run --release
```

Plain HTTP remains available when needed:

```sh
cargo run -- --http --bind 0.0.0.0:8080
just run-http
```

## Frontend

The checked-in `frontend/dist` makes the backend runnable immediately. To rebuild the Svelte UI:

```sh
just build-ui
just run
```

The ReplayWeb.page runtime is currently vendored into `frontend/public/replay-web-page` and copied into `frontend/dist/replay-web-page` for embedding. See `THIRD_PARTY.md`.

## Useful Commands

```sh
just build
just build-all
just test
just clippy
just release
```

## Docker Direction

The app is designed for a simple container later:

- build Svelte assets;
- compile one Rust release binary;
- mount a host volume at the configured data directory.

## Archive thumbnails

The optional thumbnail worker in `thumbnail-worker/` replays the first recorded page of each archive in headless Chromium and stores generated PNG files in the shared `thumbnails` directory. It backfills existing archives, processes one at a time, and retries failed captures after 15 minutes. Files are keyed by the archive's SHA-256; the app serves them at `/api/archives/<id>/thumbnail` once ready, and returns 404 while unavailable. Archives without a page URL are skipped.

`deploy/compose.yaml` gives the worker its own internal network and shares only the thumbnail directory with it. Its browser uses a local proxy that permits read-only access to the selected archive and replay assets. Thumbnail rendering is derived from the archive and may be incomplete when the original capture lacks resources. The worker does not need direct internet access. The example binds the main app to HTTP inside its private network; standalone HTTPS deployments must configure a suitable internal HTTP listener to use the worker.
