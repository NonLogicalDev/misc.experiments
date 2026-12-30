# Comparing a Gaussian reconstruction with its source photos

A sharper rendering can still put a surface in the wrong place. Keep the photo comparison, depth check and off-path inspection separate. For a scan guide, keep a fourth record of where the camera actually saw the surface.

## Isolate the failure

1. Save the artifact, camera position, target, vertical field of view and image dimensions. Include recorded poses and a pair of lateral steps. If a detail drifts relative to the wall when you step sideways, check its depth before tuning color.
2. Trace a problem pixel through the visible Gaussians. Each one's contribution is its opacity at that pixel multiplied by the light transmitted through everything in front. A tiny Gaussian very near the lens can account for almost half the image. Point count misses that effect.
3. Project the main contributors into nearby photographs. Compare the predicted camera-space depth to confident depth readings. Inspect the raw images on both sides of an edge. Glass, curtains, door movement and a real object suspended over furniture can all resemble fog.
4. Reserve camera positions before the correction. Use one group to choose between settings and another to check the choice. If the original trainer used these photos, the comparison measures the effect of the correction. It cannot establish performance on a new capture.

## Correct color only where geometry agrees

For each fit photograph, composite the current model and estimate a bounded exposure offset using opaque pixels with matching depth. For each Gaussian, collect the visible contribution, the color difference between photo and rendering and the direction from the camera to its center. Limit any one photo's weight. Require repeated depth matches.

Start with a small constant color update. To test a dependence on angle, subtract the weighted mean direction from each observation and fit a bounded slope to the residuals. Store this slope in the first-order spherical harmonics, the three terms that vary linearly with viewing direction. Compensate the constant term so the predicted change at the mean direction stays the same. Check the renderer's axis signs and coefficient layout before writing the result.

Render again before estimating the next adjustment. Compare a small step with a larger one. Reject any variant that trades away the feature being repaired, even if the whole-image error falls. Hold geometry and opacity fixed in these trials so that a change in coverage is easy to catch. See [coverage and depth checks](04-splat-coverage.md) for geometry work.

## Test what the capture supports

The offline check samples rays in the **original** model. It uses the expected depth of sufficiently opaque pixels as a proposal for a surface point. It looks for that point in every registered depth image. In this experiment a match required a reliable return within 5 cm plus 3% of camera-space depth, away from discontinuities and frame borders.

| State | Evidence | What to inspect |
| --- | --- | --- |
| Multiple angles | A matching ray within 20° of the requested view and a second within 45°, separated by at least 12° and 18 cm | Try a local correction if the raw photos are sharp and consistent. |
| Limited | Some depth agrees, but the two-angle test fails | A short sideways step that keeps the patch in frame may add the missing angle. |
| Unmatched | The model predicts a surface but no usable depth agrees | Check calibration, motion, reflections and occlusion before asking for more images. |
| Unknown | The rendering is too transparent or outside the tested depth range | Leave this region unscored. Look for measurements from a closer viewpoint. |

These thresholds describe a trial. They need calibration for a phone. Closely spaced frames provide little independent evidence. A wall seen through a window can also distort expected depth. Depth agreement alone says nothing about whether a label on a book is legible.

A live capture guide could maintain a small set of representative viewing directions, distances and sharpness scores per measured patch. Update it from sensor observations. Keep repairs out of that history. Before showing a prompt, verify that a new view would resolve the specific problem and that the proposed direction stays within the scanned space.

## Verify a window from both sides

A pane can show the right color from one camera while hiding the entire room. Separate the frame, transparent pane, curtain and interior by tracing their original point IDs. Render the same view with one indicator color per layer. The resulting pixel values measure the layers’ contributions after occlusion. Fix the evaluation mask on the earlier render so a newly transparent pane cannot escape evaluation.

- Compare photographs from several directions. Register corresponding pane coordinates, exclude the painted edges and account for exposure. Compare the observed and rendered change in color between each pair. Inspect the amplitude as well as the error. A flat pane has very little angular variation.
- Fit the directional color of the glass with spherical harmonics and adjust its opacity while leaving the geometry, curtain and frame fixed. Require several observations. Taper the correction near the sash. Check a close traverse for a rectangular second edge just inside the frame.
- Render both sides again. Verify the contribution from the room, preserve the silhouette of lace, and check parallax through each opening. Include cameras next to a mullion and from the street. Keep the measured contribution distinct from physical transmittance. Exposure and the visibility of the room affect the measurement.
- Low-order spherical harmonics can miss sharp reflections. If independently measured angles still disagree, separate the reflected and transmitted layers and test them with new views. A single baked reflection or a uniform opacity cut cannot establish correct optical behavior.
