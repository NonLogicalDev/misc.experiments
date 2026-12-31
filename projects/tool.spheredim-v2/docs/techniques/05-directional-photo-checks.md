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

## Recover a moving reflection on a glossy door

Use two photographs in which a reflected window moves across the same patch of wood. Rectify the door into a common coordinate system using its measured plane. Mask the handle, foreground objects and pixels where depth disagrees with the plane. The wood grain should line up while the reflection moves. If both move together, revisit the camera poses or the plane.

Measure how much the brightness changes between the two views. Subtract the median brightness difference over the shared mask to reduce the effect of an exposure shift. Average the absolute value of the remaining differences. Repeat this measurement on the rendered pair. Compare the location and shape of the highlight as well. Noise can produce a large brightness change in the wrong place.

Trace a weak reflection through the pipeline before changing the model.

1. Render the source Gaussians with all spherical harmonics enabled, then with only their constant color. Check the affected surface separately. A generated patch can lack directional coefficients even when the rest of the scene has them.
2. Decode the streamed artifact with the viewer's decoder. Compare the directional color at matching leaf centers using the same camera rays. Comparing a full resolution point with a coarse level of detail can misidentify the source of the blur.
3. Verify the spherical harmonic degree used by the active shader during a draw. The file header tells you what is available.

When the source fit is weak, hold geometry and opacity fixed. Fit the difference between rendered and photographed color, weighting each Gaussian by its contribution after occlusion. Compare a constant correction with a regularized fit to the first two spherical harmonic bands above the constant term. Include oblique views and shots that show only part of the door.

For directions far from the observed rays, penalize large changes to the original color. On polished wood, smoothing the chromatic part of the correction across nearby points on the same face can reduce false purple or yellow patches while retaining changes in brightness. Check a sideways walk and views from above and below. A fit that matches the training photos can exaggerate highlights just outside the captured angles.

Reserve a separate set of angles until the settings are fixed. Report errors on the door and on its brightest pixels. Verify that opacity and depth stay unchanged. A directional fit can recover some of the apparent motion of a reflection. Sharp images in a mirror may still require [explicit reflective materials and geometry](08-cycles-training-views.md).

## Reconstruct a framed mirror in a Gaussian splat

A mirror can look like an opening into another room. To tell the difference, align several photographs on the frame. Check whether the objects inside the frame match objects behind the camera. A depth sensor can report high confidence for points well behind the glass. Use the frame and the surrounding surface to locate the mirror.

For a viewer that renders only Gaussians, a light field can approximate the reflection over a limited range of camera positions. The following approach needs a good reconstruction of the opposite side of the room and enough empty space behind the mirror to contain the added Gaussians.

1. Fit a plane to the rim. Estimate the inset of the glass by checking the corners and the reflected objects in several oblique photographs. Reserve some angles for evaluation.
2. Reflect each camera center across the glass plane. Render the room through the four corners of the opening from that virtual camera. Exclude the mirror and any false geometry behind it. Check which side of the frame each reflected object should appear on before fitting color.
3. Place a back and four sides inside the measured enclosure. For each ray through the glass, record where it first hits one of those surfaces. Fit spherical harmonics there using the direction from the real camera to the hit. Give visible photographic samples more weight than synthetic views. Bound the coefficients to the range the delivery format can encode.
4. Preserve the frame and keep the added surfaces behind it, including at grazing angles. Mark the reflected image as generated and record the row ranges in the source Gaussian file. Exclude those rows from depth estimation, collision geometry and subsequent camera alignment. Paging can reorder the rows.
5. Walk sideways across the mirror, then inspect the other side of the enclosure. Check the corners for gaps, the lower edge for debris and adjacent rooms for leaks. Compare the streamed result with unused photographs wherever possible. A comparison with the virtual camera measures how well the approximation follows its target. It cannot verify the target itself.

A shallow enclosure compresses parallax. Low-order spherical harmonics can blur a reflection or make it appear to slide at steep angles. If the reflection needs to stay sharp from arbitrary viewpoints, keep the fitted plane and use a reflective material in the renderer.
