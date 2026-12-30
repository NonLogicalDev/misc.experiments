# Show or hide selected Gaussians in a RAD preview

Use **Features** to check how much a repair contributes at a fixed camera. Clear one box, compare the revealed surface, then choose **Show all**. The same selection applies in **Dots**. **Copy link** includes the hidden feature IDs in `omit`. Changing source or tab clears the selection.

The controls appear for a single RAD preview with matching metadata. A repair can include more than one object. Name the control after everything it hides. If two parts must be switched independently, keep separate labels when producing the repair. A selection that hides a door reveals only the data available behind it. Use [separate door positions](02-moving-doors.md) when the capture contains more than one state.

## Describe a scene

Place two files beside the served viewer under `features/`. Replace `example-rad` with the immutable preview artifact ID. Keep these files with the deployment so a rebuild of the web bundle preserves them.

- `example-rad.json` gives the project, artifact, row count and list of controls. Each nonempty group label adds a checkbox that switches its members together. A control can address several codes. Each code belongs to one control.
- `example-rad.bin` contains gzip-compressed unsigned bytes. Serve it as binary data without an HTTP gzip content encoding. After decompression its size must equal the number of rows, including every level of detail. Leave the last chunk unpadded.

```json
{
  "version": 1,
  "project": "sample",
  "artifact": "example-rad",
  "rows": 72000,
  "features": [
    { "id": "doors", "label": "Doors", "codes": [1, 5], "note": "Captured and generated door leaves" },
    { "id": "roof", "label": "Roof", "codes": [2, 3], "group": "Generated backfill" },
    { "id": "sill", "label": "Sill", "codes": [4], "group": "Generated backfill" }
  ],
  "aliases": { "leaf": "doors" },
  "groupExtras": { "Generated backfill": [5] }
}
```

Use `aliases` to keep existing links working when controls merge. Here, `omit=leaf` and `omit=doors` hide both door codes. Code 1 represents captured surfaces and code 5 represents the generated door. With `groupExtras`, hiding the entire **Generated backfill** group also hides code 5. The captured door remains visible until the user clears **Doors**. Keep stationary frames, transoms and adjacent glass on separate codes.

## Preserve the relationship between labels and geometry

1. Carry a label through conversion for every generated Gaussian. If the encoder reorders rows, verify the association against the decoded centers and opacities. Check coincident centers explicitly. Match the final RAD digest before publishing the labels.
2. Write each label at `chunk * 65536 + slot`. Reserve zero for unclassified rows. Give a parent its children's code only if all its children agree. Reserve 255 for mixed parents. Those parents remain visible, so distant views can retain traces of a hidden feature.
3. Use the same pose to inspect the enabled, hidden and restored results. Test a free view and a source camera. Cross a page boundary, return to the same camera, and verify that the setting still affects the intended object. Check any inferred masks against nearby frames, especially the jambs and sill of a moving door.
4. Repeat after re-encoding. A matching row count alone cannot establish identity.

The [manifest reader](../../cmd/spheredim-viewer/src/scene/features.ts) accepts 1 to 254 as feature codes and limits a mask to 67,108,864 rows. The [GPU filter](../../cmd/spheredim-viewer/src/scene/featureFilter.ts) translates Spark's resident page indices back to source chunks. The [controls](../../cmd/spheredim-viewer/src/panels/SceneFeatures.tsx) request the compressed labels only when a feature is hidden. Keep project-specific names and data out of the shared renderer.

## Bake a reconstructed surface into the Gaussian model

Use a standalone model for each candidate. The viewer should render the result with its normal Gaussian renderer. Retain the previous checkpoint for comparison. A visibility label for the generated surface can help inspect its extent, but hiding those rows cannot restore the old field.

### Fit and check a surface

1. Reserve several capture positions before fitting. Export the evaluated mesh at its measured pose, including bevels and other modifiers. Sample triangle interiors in proportion to area and remove redundant samples with a spatial grid.
2. Project samples into the remaining photographs. Rasterize the mesh from each camera and reject samples hidden behind a nearer face. Weight the surviving colors by incidence angle, measured depth agreement, confidence and sampling distance. Reflection and transmission can make a single surface color unreliable.
3. Keep a separate range for surfaces that lack reliable photographic color. Estimate their appearance from several aligned Cycles views and blend it into neighboring measured colors. Record the source digest, model digest, row ranges and mask digest. Mark both ranges as generated because the geometry came from a model.
4. Compare the unmodified scan, a removal-only trial and the repaired scan from identical cameras. Keep the validation mask fixed. Check color error, holes and early occlusion independently. A table can become clearer from above while a nearby captured mug loses detail. Use lateral movement to check silhouettes and reveal seams.
5. Fit spherical harmonics from the training photographs where the same surface changes appearance with viewing direction. Regularize the coefficients where few cameras observe the surface. Keep the geometry fixed while testing the color fit. Never use camera positions as runtime switches for the repair.
6. Include the fitted Gaussians in the source stream before building the level of detail hierarchy. Verify the decoded leaf centers against the retained source centers. Rematch labels after sorting, including coincident centers. Carry the measured camera reference on the preview output.
7. Check the baked artifact from the same cameras again. A renderer may select coarse parents near a page boundary. Judge the loaded view and the moving view separately.
