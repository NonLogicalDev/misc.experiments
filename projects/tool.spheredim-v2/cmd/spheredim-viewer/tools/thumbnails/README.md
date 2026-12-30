# Project thumbnails

Pick an image or a saved 3D view for each project. This optional tool renders 480 × 270 JPEGs with Chromium. Opening the picker only loads the small previews. Each viewer host can show its own selection.

## Choose the sources

Save a file such as `sources.json` outside the served directory. Use the project IDs shown on the cards. Choose one source per project.

```json
{
  "garden": { "view": "/projects/garden/?tab=preview&splat=preview-id&camera=1,2,3,0,0,0,65" },
  "studio": { "artifact": "image-artifact-id" },
  "walk": { "image": "/api/resources/photos/walk.zip/member?name=frame_00123.jpg", "rotate": 90 }
}
```

- For a 3D scene, open the Gaussian splat, point cloud or mesh. Frame the shot and use **Copy link**. Paste the link into `view`. The renderer uses the active model canvas and hides the controls. For a large scene, increase `settleMs` from the default 3500 to allow more time for detail to load.
- For an image artifact up to 64 MiB, set `artifact` to its ID in that project.
- For an archive member or a reference image, set `image` to its image URL under `/api/resources/` or the project's API. Links must use the same origin as the viewer. A path starting with `/` works on any host serving those projects.
- To adjust framing, set `crop` to `[left, top, width, height]` in source pixels. The tool crops first, rotates clockwise by `rotate` degrees in 90° steps, then fills the card with a centered crop.

## Render and serve

Run these commands from the SphereDim project root. Set `CHROMIUM` to the path of a local Chromium executable. Only the rendering tool needs Node.js and Playwright Core.

```sh
mkdir -p .local/thumbnails
.local/bin/spheredim-viewer --server http://127.0.0.1:5189 --viewer thumbnails=.local/thumbnails
```

With the viewer running, install the tool's dependencies and render the selected sources.

```sh
tool=cmd/spheredim-viewer/tools/thumbnails
(cd "$tool" && bun install --frozen-lockfile --ignore-scripts)
export CHROMIUM="$(command -v chromium)"
node "$tool/render.mjs" http://127.0.0.1:5190 sources.json .local/thumbnails
```

After changing one shot, append its project ID to the render command. This preserves other entries. Running without IDs replaces the manifest with the full selection. Refocus the viewer or wait up to 30 seconds for the update.

You can also provide images directly. Place JPEG, PNG or WebP files beside a `manifest.json` like `{"garden":"garden.jpg"}`. Choose a new filename when replacing a cached preview. A missing image falls back to an icon.

Anyone with access to the viewer can read the mounted directory, including old images. Keep the source list private and remove obsolete images from the directory when needed.
