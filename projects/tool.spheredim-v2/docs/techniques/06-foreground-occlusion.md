# Find floating Gaussians with contrasting surfaces

A dark streak in front of a reconstructed wall could be a real cable, a misplaced Gaussian or a blurred edge of the wall itself. Render a temporary black surface and a white surface at exactly the same depth to measure how much of the streak lies in front. Then check each contributor against the capture before changing the scene.

This is an offline diagnostic for a renderer that exposes front-to-back alpha compositing. It requires access to the Gaussians and camera calibration. The viewer's **Copy view** command supplies a repeatable camera. An ordinary screenshot can help locate the streak, but display processing changes the numbers needed below.

## Choose the test surface

1. Save the original model, row order, pose table, transforms, camera link, viewport and level of detail. Follow the [coverage checks](04-splat-coverage.md) to select a recorded camera and several separated free views. Keep at least one lateral sequence for evaluation.
2. Fit the expected surface from measured points, calibrated silhouettes or a mesh. For a wall use a bounded plane. For a curved object use the first ray intersection with the fitted shape. In an open region use a depth plane restricted to a volume believed to be empty. Exclude known silhouettes and regions where the depth is ambiguous.
3. Rasterize the test depth and a validity mask at the exact camera intrinsics. Use the same units and depth convention as the splat renderer. Convert radial range to camera-axis depth if needed. Repeat just in front of and behind the estimated surface to see how sensitive the result is to placement.
4. Disable the replacement layer while diagnosing the original model. Hold the camera, Gaussian ordering, exposure, lighting, sampling and detail level fixed. The test surfaces are opaque, unlit and do not cast shadows or reflections.

## Measure foreground opacity

At one pixel let **F** be the premultiplied color accumulated before the test depth and **T** the remaining transmittance. With black at zero and white at one in the renderer's compositing space, the two colors are **B = F** and **W = F + T**. The foreground opacity is **1 − (W − B)** in each channel. For example, black and white results of 0.35 and 0.55 imply 80% foreground opacity. A completely clear ray gives zero obstruction.

One front-to-back pass can compute both results. Use the renderer's actual projected Gaussian opacity at the pixel, including its footprint and opacity clamp. The following pseudocode uses center depth for sorting, as in many 3D Gaussian Splatting (3DGS) renderers.

```text
for each pixel with valid test depth:
    F = (0, 0, 0)
    T = 1
    for each contributing Gaussian i from near to far:
        if depth[i] >= test_depth[pixel]: break
        alpha = projected_opacity(i, pixel)
        weight = T * alpha
        contribution[i] += weight
        F += weight * color(i, camera)
        T *= 1 - alpha
    black[pixel] = F
    white[pixel] = F + (T, T, T)
    blocked[pixel] = 1 - T
```

Check that the sum of the contributions equals the sum of blocked opacity inside the mask, within floating-point tolerance. If both colors come from the same accumulation, their difference checks the arithmetic only. Independently test the depth convention with a known opaque patch on each side of the plane. Save the mask, depth, obstruction map, source row IDs and per-view weights. Report the masked pixel count with the mean opacity. Compare identical masks across variants.

## Separate intersection from occlusion

A Gaussian centered behind the plane can extend through it. A branch far in front can hide the plane without touching it. Check both cases.

For a locally planar surface with unit normal **n**, point **p**, Gaussian center **μ** and covariance **Σ** in the same frame, the signed center distance is **d = nᵀ(μ − p)**. The projected standard deviation is **σ = √(nᵀΣn)**. Flag possible intersections when **|d| ≤ kσ** within the surface boundary. A starting value of **k = 2.5** describes a chosen extent of an unbounded Gaussian. Sweep it against known edges. Near a crease, test each relevant face.

Center-depth sorting approximates the order of large ellipsoids. Inspect splats that straddle the plane separately. A high weight, intersection or repeated appearance in several views identifies a candidate for inspection. None establishes that the object is spurious.

## Test the removal against measured depth and color

Project the candidate into calibrated source cameras with different baselines. Reject or downweight unreliable depth near silhouettes, motion, glass, reflections and sensor limits. Estimate tolerances from registration residuals and depth noise at the relevant distance.

| Observation on a source ray | Interpretation for an opaque candidate |
| --- | --- |
| Measured depth agrees with candidate depth | Protect the observed surface. Check for a misplaced or oversized footprint. |
| Reliable measured depth lies farther away | The sensor saw through the candidate's proposed position. Look for the same free space from another direction. |
| Reliable measured depth lies closer | A foreground object obscured the candidate. This view cannot settle its existence. |
| Missing or unreliable measurement | Keep the geometry uncertain. Search other images for color or silhouette evidence. |

For a few candidates, render each one disabled and measure the change in photo error. For many candidates, estimate the same change from the compositing pass. Let **C** be the final pixel color including the background, **F** and **T** the accumulated color and transmittance immediately before candidate **i**, **c** its color and **a** its projected opacity. Front-to-back compositing gives the following result when the later contributions stay in the same order.

```text
C_without_i = C + a / (1 - a) * (C - F - T * c)
change_in_error = abs(C_without_i - photo) - abs(C - photo)
```

A positive change favors retaining the Gaussian. Evaluate the color difference in a common exposure and color space. For nearly opaque contributors or early termination, rerender without the Gaussian because the stored pixel may contain too little information about the background. Check the estimate against explicit renders on a sample of candidates. Record which views could actually see them.

## Decide what to change

- **Repeated free-space evidence and better photo agreement after removal.** Try a reversible opacity reduction. Compare it with removal and with shortening the long axis of the Gaussian.
- **Obstructs a free view but helps a source photo.** Find the physical surface carrying the missing color. Try [reconstructing the surface and fitting the join](07-surface-reconstruction.md) before suppressing the old contribution. Sliding a splat along one camera ray can preserve that projection while breaking parallax elsewhere.
- **Evidence conflicts or is absent.** Keep the original and store the alternate mask separately. Use [separate object states](02-moving-doors.md) when the scene changed between captures.

Always render the complete edit again. Removing several overlapping splats changes what becomes visible behind them. Compare the obstruction, source photographs, edit boundaries, real openings and lateral motion. Keep a mapping from original rows to edited rows. Conversion to a paged model can reorder or merge them.

For related work on choosing complementary views for post-training removal, see [CleanGS](https://arxiv.org/abs/2601.00913). The contrasting surfaces above provide a diagnostic when no reliable object segmentation is available.

## Test haze and detached specks separately

A clear view through a doorway can conceal a hole in the wall behind you. Save a short route through the opening in both directions. At the threshold, take a step to each side without turning the camera. The jamb should hide different parts of the next room as you move. Check the wall above the furniture on the return trip.

Start with all Gaussians at their original resolution. If only the paged preview shows the problem, check its level of detail, clipping and sorting before editing the model.

1. **Find the obstruction.** In a volume the scanner saw through, render the accumulated opacity up to a fixed camera-space depth. Keep that depth constant across versions of each view. A diffuse veil can come from overlapping ellipsoids even when none of their centers looks isolated.
2. **Check detached specks against depth.** Compare each center with the nearest stereo surface and with depth maps from separated camera positions. Ignore missing measurements and depth discontinuities. A small cluster with few neighbors deserves inspection if several rays pass through it. Protect real wires, glass and curtain folds. Neighbor distance alone would also flag those features.
3. **Render the removal mask alone.** Preserve the color, scale, orientation and opacity of every surviving Gaussian. If a well-supported surface appears, leave it alone. If opacity collapses, locate the missing surface from photographs and measured depth before filling it.
4. **Refit only the exposed region.** Keep the surrounding geometry fixed. Fit color to visible contributions from calibrated photographs, weighting each contribution by its projected opacity times the remaining transmittance. Check the fit on separate views. A fitted wall can match one exposure and look much too bright from the opposite side.
5. **Check the saved model.** Compare the original, the removal alone and the repair at identical poses. Report opacity in front of the expected surface, coverage through the whole ray and [error against the source photos](05-directional-photo-checks.md) separately. Repeat the route in the paged viewer before replacing the baseline.

### Use the photographs to veto a removal

In a hallway test, two separated depth observations and a gap to the nearest stereo point helped locate suspect Gaussians. Removing isolated candidates on that evidence alone made the affected pixels slightly less accurate. The following extra check improved the result.

1. Start with a fixed volume of measured free space. Reject a depth vote near a silhouette. In this test, all nine pixels around the projected center had to carry confident depth and agree on a surface farther away. Require observations from separated positions. We used at least 22 cm of translation and 8° between rays.
2. For each visible candidate, use the [compositing equation](#test-the-removal-against-measured-depth-and-color) to estimate how its removal changes the sum of absolute RGB errors. Skip pixels with an unreliable background. Accumulate the reduction in error and the visible contribution across pixels. Record how many cameras benefit and how many lose detail.
3. Divide the total reduction by the sum of visible contributions. In this test, colors were in the range 0 to 1. We kept removal candidates with a ratio above 0.04, at least two favorable views and at least twice as many favorable as unfavorable views. Recheck those cutoffs on each capture.
4. Remove the shortlisted Gaussians together in a copy. Render the complete model again from cameras excluded from selection. Measure both versions on the same pixels and inspect the worst individual regressions.

Of 4,886 candidates checked across 57 photos, 671 passed. We compared 18 other camera poses at 384 × 288. Across the 34,132 pixels where at least one channel changed by more than 3 levels out of 255, mean absolute channel error fell from 18.56 to 17.79. Nine views improved, seven regressed and two had no pixels above that threshold. These views were excluded from selection but belonged to the original reconstruction. The result supports using the photo check to narrow a review list. Inspect each affected region before accepting it.

### What the reverse view caught

In an indoor scan, a broad repair made a doorway clearer from the bedroom. From the hall, a dark strip appeared above the beds. Across three views separated by 13 cm, between 5% and 11% of pixels in the wall crop had accumulated opacity below 0.5. Restoring the original corridor face and extending the measured bedroom wall behind the surviving detail closed the gap in all three crops.

The following comparison used the same source model and a 324 × 416 viewport. For the removal test we hid every original Gaussian the repair displaced, including those representing furniture. It shows how much coverage the replacement must supply.

| Measurement | Original | Removal alone | Local repair |
| --- | ---: | ---: | ---: |
| Bedroom pixels with accumulated opacity below 0.9 | <0.01% | 39.08% | 0.08% |
| Reverse angle in the bedroom, same threshold | 0.19% | 33.91% | 0.18% |
| Window cabinet, same threshold | 11.18% | 11.32% | 0.58% |

In the first view, mean opacity from centers in the first 75 cm along the camera axis fell from 74% to 18%. The hallway showed a much smaller change. Only 10 of 24 photo comparisons improved, despite a slight drop in average pixel error. These photographs also contributed to the original reconstruction. Use this comparison to identify where the repair helps and where to keep the original. The test distances and opacity thresholds depend on the scene.

## Check the result from multiple elevations

Use a tightly bounded opaque surface for a known roof or wall. Render it once alone and once with the candidate foreground. Give the two groups different constant colors and disable their directional terms for the diagnostic. Erode the silhouette of the isolated surface so the test ignores uncovered pixels at its edge. Accumulate each foreground point’s share of the remaining obstruction using the same projection and opacity as the normal render.

Check the high contributors against other cameras and the physical boundary. A large Gaussian can obscure a roof while its center is below the roof plane. A real pine can do the same even when the training path misses its crown. Look for a trunk, repeated source silhouettes and depth support before changing it. Keep the list of original point IDs and retest after the first removal exposes the next layer.

For noisy foliage, compare each free view with a small local median at two scales. Use the residual to find points that repeatedly produce isolated highlights or dark streaks. Measure real depth agreement before reducing their opacity. Hold back some free cameras and repeat the test while moving. A lower count of isolated pixels can also result from losing thin twigs, wire or reflected glints.

## Measure translucent layers along the viewing ray

A pixel can look foggy even when its total opacity is one. For each camera, sort the contributing Gaussians by depth and compute each contribution as its opacity times the transmittance left by nearer samples. Record the depth where accumulated opacity first reaches 0.5. If it never reaches that value, flag the pixel as missing coverage.

Sum contributions well in front of this depth. Set the separation threshold from the scene scale, the noise in the depth images and the uncertainty in camera registration. Save both the image of that sum and each point’s share across views. Look for large, low-opacity points that repeatedly sit in this foreground layer. Compare the result with free-space measurements in depth images and with the change in photo error when opacity decreases.

Test the most suspicious points first. Preserve a copy of the old opacity and re-render after each small change. A decrease in separated contributions alone is inconclusive. A branch in front of sky, lace in front of a window and a thin railing can all produce the same signal. Check silhouettes and photo agreement separately. Inspect the result in several nearby views, including cameras excluded from the selection.

## Rank viewpoints by depth entropy

Sweep both directions of a walking path. Vary the camera height and lateral position. Include oblique views along walls and ceilings, at the edge of steps and through openings. Keep a separate group of cameras for checking the result. Record the width, height, field of view, camera matrix and model digest. A camera inside the jamb and a floating door can give similar images. Check clearance against the registered depth maps before editing either one.

For each pixel, sort the visible Gaussian centers by camera depth. Let each weight equal the Gaussian's projected opacity multiplied by the transmittance left by nearer Gaussians. Sum the weights to get the pixel opacity. In this experiment, a ray below 0.5 opacity has insufficient coverage. Report its frequency separately. Removing the foreground can otherwise appear to improve a score by revealing a hole.

1. Accumulate weights in bins using `floor(log(1 + z) / 0.035 + offset)`, where `z` is positive camera depth in metres and the logarithm is natural. Choose a width suited to the capture noise. The example width covers about 7 cm at 1 m and 18 cm at 4 m.
2. Normalize bin masses by total opacity. Compute Shannon entropy in bits, `H = -sum(p * log2(p))`, skipping empty bins. Repeat with offsets 0 and 0.5 and average the two entropies. This reduces sensitivity to a depth boundary cutting through one board.
3. Use `2^(-H)` as a concentration score. A single occupied bin scores 1. Two equal, well-separated layers score 0.5. To score a Gaussian across cameras, average ray entropy using its visible contributions as weights, then apply the same transform. Store the observation count alongside the score. Keep unseen points unscored.
4. Save a heat map and rank the views. Inspect both high entropy and low coverage. Compare the same rays after correction and check camera motion, occlusion boundaries and error against photographs. Keep thin structures visible. A better score can come from replacing a transparent window with one solid plane.

This measures the spread of visible depth on a sampled ray. It cannot estimate the probability that a reconstructed point is in the correct place. It also treats two distant layers like two adjacent layers when both fall into distinct bins. Record the separation in metres when that distinction matters. A wide field of view or steep viewing angle can spread contributions on a sound surface. Test the same view from the opposite side.

The shifted bins and point attribution above are a local diagnostic. [InfoNeRF](https://arxiv.org/abs/2112.15399) uses ray entropy to constrain training with sparse observations. [Mip-NeRF 360](https://arxiv.org/abs/2111.12077) penalizes distance between samples along a ray with its distortion loss. [2D Gaussian Splatting](https://surfsplatting.github.io/assets/paper/paper.pdf) combines depth distortion and normal consistency with oriented surface elements. These methods motivate different checks for diffuse density and surface geometry.

## Check a sudden change while walking

A free camera can pass through a real object between two plausible views. Keep the original path and the model fixed while diagnosing the transition.

1. Find abrupt changes between adjacent renders. One approach is to estimate optical flow in both directions and warp the next frame back to the first. Compare grayscale differences where the return displacement is small. When comparing models, use the intersection of their valid pixels and report how many survived. Large camera steps, blurred regions and occlusions can defeat the correspondence test.
2. At the worst step, render a row of lateral offsets at two heights. Inspect the fraction of the view occupied by very near, opaque surfaces. Check which side of the path has clearance. Use the closest registered photographs and depth maps to identify a door, curtain, window bar or other boundary. A color change alone cannot identify the occluder.
3. Repeat the crossing in both directions along a smooth curve through the recorded camera positions. Keep this walk separate from the original stress test. If the veil disappears only when the camera moves, the new route can improve navigation. It provides no evidence that the model improved.
4. For a pane, pick a point on the glass. Move the camera parallel to the glass on each side. Scale the offsets in proportion to each camera’s perpendicular distance to the pane and reverse the sign for the opposite side. The cameras then face one another through the same point. Check whether the trim stays fixed, the room shifts behind the glass and the reflected scene changes with angle. Compare each side with its own source exposure.

## Would removing the point reveal the right color?

A depth camera can miss a wire, a curtain or the edge of a door. First project the Gaussian center into the confidence-filtered depth maps. Record agreement, disagreement and missing observations separately. Reject a claim of empty space when the measured depth changes abruptly at the projected pixel. Count independent camera positions and record their separation. A burst from a stationary camera provides little evidence of parallax.

For each candidate, test the effect of removing its contribution in the original capture views. Use the same front-to-back order as the renderer. At a pixel, let F be the color already accumulated in front, T the remaining transmittance, a the candidate’s opacity at that pixel and c its color. If the composited pixel is C, the estimated pixel without the candidate is

```text
C_without = F + (C - F - T a c) / (1 - a)
```

Use linear radiance when the renderer operates in linear light. Skip nearly opaque samples when the renderer stopped before evaluating the background. A missing contribution behind a surface can make the subtraction unstable. Re-render the shortlisted changes together with normal visibility and ordering. Removing two overlapping points can reveal a third surface that neither individual test saw.

Compare the result with photographs excluded from the selection step. Inspect the revealed surface in a lateral sweep. A reduction in depth conflicts accompanied by a new bright slit, missing branch or broken highlight is a reason to restore those points and reconstruct the background first.

## Check a whole scene away from the capture path

A splat can reproduce the original photographs while a cloud of low-opacity Gaussians hides the next room from a position a step to the side. Save two separate sets of cameras before fitting a candidate.

- Reserve photographs across the capture, including return passes and changes in exposure. Record whether those images contributed to camera tracking, initialization or texture projection. Excluding a photo from optimization alone still lets its pixels influence initialization.
- Sample free cameras independently of the recorded path. Look along walls, across doorways in both directions, up toward the ceiling and down along the floor. Vary height and lateral offset. Replay recorded problem routes as additional tests. Keep field of view and aspect ratio fixed for each comparison.

For an RGB-D capture, unproject reliable measurements into world coordinates and project them into each test camera. Group nearby frames by capture time before counting agreement. Estimate the closest depth supported by several groups. Exclude discontinuities, ambiguous pixels and regions with too little evidence. Record how much of each image remains. A depth map derived from the same scan can reveal disagreement with the fit, but cannot independently establish the true geometry.

For each valid pixel, sum the front-to-back opacity contributions of Gaussians closer than the measured depth minus a tolerance. Allow for depth uncertainty and the spacing of the surface samples. Report the average foreground opacity separately from the fraction of the entire image with low accumulated opacity. A foreground score can improve when a wall disappears. Inspect the two images together and rank the worst regressions by room. If a new surface encloses an evaluation camera, check its position against the photographs and repeat the view from nearby walkable space. Keep the original result in the comparison.

### Separate camera errors from depth errors

Match features between separated photos. Withhold entire image pairs and nearby tracks for validation. Compare the reprojection error of depth samples with the epipolar error of the photo matches. If moving the cameras reduces reprojection error but increases epipolar error, test the depth estimates with the cameras fixed. Check scale changes on repeated visits and on both sides of room transitions. A scale that helps one part of a trajectory can double an edge elsewhere.

### Limit drift from measured surfaces

Keep the measured surface samples before fitting appearance. Train a separate candidate initialized with thin Gaussians oriented along the surface normals. Compare that initialization, the trained splat and a copy with unsupported centers attenuated. [DN-Splatter](https://maturk.github.io/dn-splatter/) describes depth and normal supervision. [2D Gaussian Splatting](https://surfsplatting.github.io/) describes oriented surface elements and depth distortion. These are related approaches with different rendering and training requirements.

For a first test, build a nearest-neighbor index over the measured surface samples. Let `d` be the distance from a fitted center to the nearest sample. Choose `near` and `far` from the observed registration error and surface spacing in a well-measured region. Scale opacity in probability space before converting back to the model's representation.

```text
t = clamp((d - near) / (far - near), 0, 1)
opacity_after = opacity_before * (1 - t*t*(3 - 2*t))
```

Use this test only where the reference surface is reliable. Thin furniture, mirrors and windows can have valid photo evidence and no useful scanner depth. Preserve them separately and mark inferred replacements. Compare source photographs again after filtering, including close views of high-contrast textures. A reduction in floating fragments can still cost detail in those views.
