# Blend a reconstructed surface into a Gaussian splat

A repair can close the hole yet look like a separate object. Look at the join while moving sideways. If the patch slides against its surroundings, check the geometry. If it stays in place but looks painted on, check texture, coverage and the way light changes with viewing direction. If it only stands out at a distance, compare the full-resolution model with the viewer's levels of detail.

In **splat surgery**, keep a local edit reversible. A fitted mesh describes the physical shape. The Gaussians describe its appearance from different cameras. Start with the mesh as a scaffold and test whether fitting the Gaussians to photographs makes the join less visible. The experiments below are proposals for an offline reconstruction workflow. SphereDim can compare the outputs. They require a renderer or trainer that exposes the quantities being adjusted.

## Establish the evidence

Save an immutable source model, an editable copy of the affected region, calibrated images and a camera manifest. Include intrinsics, distortion, units, world transforms, depth convention, exposure, crops, viewport size and camera IDs. Record which cameras contributed to the original fit. Start with the [local repair procedure](01-local-splat-repair.md) and [directional photo checks](05-directional-photo-checks.md).

| Symptom | First check | Candidate repair |
| --- | --- | --- |
| Few points on a visible wall | Are the original photographs aligned at its edges? | Reconstruct dense depth or fit a plane. Sparse features alone leave smooth surfaces underrepresented. |
| Background visible through a solid | Is there a depth-supported surface at that location? | Recover the layer from other views and measure the missing opacity. |
| Haze, detached streaks or specks | Which splats block a surface at a known depth? | Use [contrasting surfaces and front-to-back alpha compositing](06-foreground-occlusion.md). Protect real foreground detail. |
| Double contours | Did a door move, or do nearby fixed edges also split? | [Separate capture states](02-moving-doors.md) or correct alignment before fitting appearance. |
| A regular, unusually clean patch | Compare neighboring materials at the same distance, incidence angle and projected size. | Test local sampling, reflectance, exposure and resolution separately. |
| No camera sees the missing side | Can silhouettes, repeated shapes or symmetry constrain it? | Build a separate inferred layer. Keep the unresolved extent visible in the evidence record. |

## Recover the physical surface

1. **Structure from Motion (SfM).** Inspect feature tracks, reprojection error, camera separation and alignment. When existing poses register correctly, keep them fixed for the first local triangulation. A feature seen repeatedly from nearly the same position gives poor depth. See the [COLMAP guide to known camera poses and triangulation](https://colmap.github.io/faq.html).
2. **Multi-view stereo (MVS) and depth fusion.** Back-project reliable depth into the common frame, reproject into other cameras and retain compatible layers. Use coarser scales to establish shape on low-texture surfaces, then refine boundaries at higher resolution. Preserve thin objects and real openings. See [Multi-Scale Geometric Consistency Guided Multi-View Stereo](https://openaccess.thecvf.com/content_CVPR_2019/papers/Xu_Multi-Scale_Geometric_Consistency_Guided_Multi-View_Stereo_CVPR_2019_paper.pdf#page=5).
3. **Point cloud inpainting.** Fit local planes, profiles or curved surfaces to the supported points. To replace missing trim, match a neighboring section at both ends of the gap before transferring its geometry. [Adaptive Non-Rigid Inpainting of 3D Point Cloud Geometry](https://arxiv.org/abs/1804.10422) describes finding and adapting exemplars from the same cloud.
4. **Provenance.** Keep measured feature tracks, fused depth, inferred shape and generated appearance distinguishable. For each addition retain the supporting cameras, uncertainty, source and transform. A copied profile can constrain the back of a shelf without revealing what was printed on it. Exclude inferred points from future measurements of capture coverage.

## Initialize Gaussians on the surface

Use the local normal and two tangents as a basis. Set the narrow axis from the measured depth spread and the two tangent axes from the intended footprint. Sample more densely at supported detail and silhouette changes. Check gaps and overlap in the actual cameras. [3D Gaussian Splatting for Real-Time Radiance Field Rendering](https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/) describes optimizing anisotropic Gaussians and their density. [2D Gaussian Splatting for Geometrically Accurate Radiance Fields](https://arxiv.org/abs/2403.17888) uses oriented disks with ray intersections. A thin 3D ellipsoid still uses the 3D renderer's projection and sorting rules.

For a second initialization, estimate the **joint distribution** of attributes in intact, well-observed examples of the same material. Match the capture distance, angle and level of detail. Work in the local tangent frame and compare projected sizes in pixels as well as lengths in scene units.

- Measure neighbor spacing, local density, scale ratios, orientation relative to the normal and signed distance to the fitted surface.
- Measure opacity together with overlap. Estimate spatial color variation at several scales and the correlation between neighbors. Separate base color from directional spherical harmonic coefficients.
- Exclude floating fragments, clipped highlights, depth discontinuities and moving objects. Compare several donor regions. If no donor is reliable, keep the simpler initialization.
- Transfer neighborhoods or correlated samples. Transform covariances into the target frame. Refit directional color under the new illumination if copying it would move a highlight with the donor. Preserve the random seed and compare against regular sampling.

A donor can reproduce an artifact as easily as a material. Judge this proposed initialization by photographic agreement and motion. Adding arbitrary jitter or blur can make the boundary harder to see while damaging real detail.

## Fit opacity and appearance together

Use three regions. Freeze the trusted exterior, allow limited changes to both old and new splats in an overlap band, and fit the missing interior according to the available evidence. Set the overlap width from local projected footprints and uncertainty. Stop the band at true occlusion edges.

For one ray through one physical layer, front-to-back alpha compositing gives

```text
A_combined = A_old + (1 - A_old) * A_patch
A_patch    = clamp((A_target - A_old) / (1 - A_old), 0, 1)
```

If the existing layer contributes 0.70 and the target is 0.95, the entire patch should contribute about 0.833 on that ray. Skip saturated rays. Exclude foreground objects and distant background from the layer estimate. Applying 0.833 to every overlapping Gaussian would overshoot. Fit a common set of 3D parameters to many rays. Retain transparency where the material requires it.

1. Fit broad shape and silhouette first. Penalize depth spread on a single surface, penetration into measured free space and motion away from well-supported geometry. Check for duplicate layers.
2. Estimate exposure and white balance from reliable surroundings. Fit base color, opacity, scale and rotation against the combined rendering. Penalize both color residuals and gradient differences across the join. Preserve genuine changes of material.
3. Relax the position and normal constraints in stages where several views support the change. Retain strong geometric constraints where observations are sparse. Fit angular appearance last. Recheck depth and transmitted background after every stage.
4. Compare an isolated patch, the untouched scan and their full composite. If the patch looks right alone but doubles a contour in the composite, inspect the old contributors before adding more points. [SplatFill](https://arxiv.org/abs/2509.07809) studies depth-guided placement and selective refinement in 3D scene inpainting.

## Choose between real and synthetic views

Where photos exist, use visible source pixels weighted by sharpness, viewing angle and depth agreement. Correct alignment before changing color. Preserve subtle surface variation and match effective resolution across the join. Inspect a close view and the viewer's coarser levels. A crisp roof against a blurred wall can reveal a mismatch in capture coverage. Recover detail from sharper photos where possible.

For unseen regions, [use Blender Cycles to render a common 3D hypothesis](08-cycles-training-views.md). Keep synthetic supervision separately weighted and masked. [RI3D](https://arxiv.org/abs/2503.10860) distinguishes repairing visible regions from synthesizing missing content. [IMFine](https://openaccess.thecvf.com/content/CVPR2025/papers/Shi_IMFine_3D_Inpainting_via_Geometry-guided_Multi-view_Refinement_CVPR_2025_paper.pdf#page=1) studies geometry-guided multi-view refinement. Independent image fills can disagree when the camera moves.

## Mark generated areas

Check whether the gap is a real opening, an occlusion or a reconstruction failure. Inspect calibrated photographs from both sides, depth consistency and camera alignment. Try recovering visible detail from other views. Record the views checked and the unresolved geometry or appearance. A low-opacity pixel alone cannot tell you what belongs there.

When the available evidence cannot resolve the missing part, complete it with the least speculative 3D shape and material consistent with the scene. Match surrounding scale, wear, illumination and reflections across the join. Preserve measured silhouettes and openings. Leave unreadable text indistinct. Test with lateral motion and lighting changes where available.

- Tag the actual contribution `generated` even when it blends perfectly. Separate shape from appearance. A photograph projected onto an invented back can support its color without establishing its depth. Leave unreviewed data unknown.
- Save source IDs, method, evidence, uncertainty, a reversible mask and the original values. Keep the tag independent of retention and confidence. A promoted model can contain generated regions.
- Bind row ranges to the exact source file hash and row order. Remap IDs when filtering or sorting. Children inherit their parent’s provenance. Preserve mixed contributions through blending and level-of-detail aggregation. If conversion loses the mapping, publish the source mask and identify the limit.
- Render a diagnostic pass using the same depth order and opacity as the beauty pass. Sum each generated contribution weighted by its opacity and the transmittance in front of it. Keep the overlay optional. Verify hidden surfaces cannot paint over foreground objects.
- Exclude generated content from capture coverage and independent validation. Replace it when new observations resolve the uncertainty. Keep the original evidence and the history of what changed.

## Test whether the repair generalizes

Before fitting, split cameras into spatially separated groups for fitting, selection and final evaluation. Keep adjacent burst frames together. For a controlled test, hide a connected region of a well-observed object. Remove its source pixels, depth, derived textures and geometry from the fitting inputs. If the original model or an environment map still contains the hidden evidence, rebuild the affected inputs or label the trial as a repair comparison. It cannot establish recovery of unseen detail.

| Variant | Question it answers |
| --- | --- |
| Original and direct mesh sampling | Does a surface close the opening without damaging existing evidence? |
| Sampling from nearby material | Does local appearance explain why the patch stands out? |
| Surface constrained by real photographs | How much can measured views recover? |
| Gaussians fitted to Cycles views | What does the inferred geometry and lighting contribute? |
| Real and synthetic views with gradual constraint relaxation | Does the combined fit improve the join without introducing new artifacts? |

Keep masks, poses and rendering settings fixed. Save the signed distance to the intended boundary and measure color and gradient residuals in a band on both sides. Include every variant's changed footprint if the edit moves. Report per-view results, interior and exterior errors, free-space conflicts, missing coverage and new doubled edges. Inspect lateral motion for popping, drifting reflections and changes in sharpness. Free cameras reveal continuity problems but supply no photo ground truth.

Keep a variant only if it improves the intended failure, preserves supported detail and survives export. Verify the converted artifact, camera association and unchanged regions. Record rejected variants and their failure views. Preserve the original and a reversible change set when a visually cleaner result contradicts measured evidence.

## Separate glazing, curtains and reflections

A window can produce several plausible depths. Compare the sill, outer frame, mullions, glass and fabric separately. Inspect the depth histogram over narrow horizontal strips. A deeper peak confined to the middle of each pane can belong to the curtain. Fitting one plane to all the samples can tilt the window and move the frame.

1. Rectify the exterior photographs against a plane fitted to the frame. Check both horizontal rails and vertical mullions across cameras. Keep the shutter or curtain on a separate layer at its own observed depth.
2. Choose a sharp reference image for each continuous area. Blend overlapping photographs only where they agree. Inspect the boundaries of every source image in oblique views. A seam can follow a source crop even when the geometry lines up.
3. Fit angular color where the light changes with viewing direction. Check reflected objects on the glass and transmitted light through the cloth from both sides. An improvement in mean color error can coincide with a loss of detail in lace or lettering.
4. Test again after adding the exterior. Previously translucent splats may have depended on a dark background. Fit appearance with the new surroundings in place. Reserve whole camera segments and compare the original opening against a view from outside.

## Check provenance after conversion

Prefer an explicit source index from the converter. If it reorders points and preserves every center bit for bit, a second option is to compare the complete multiset of center coordinates before and after conversion. Check multiplicities and reject ambiguous matches between different labels. This method fails if the converter moves or merges the centers. Check leaf count, every page boundary and the full file digest. For a hierarchy, propagate a region only if every child has that label. Mark a parent with differing child labels as mixed. Render visibility masks from the leaves when a mixed parent cannot express the proportions.

## Recover a textured background when depth is sparse

Use [multi-view stereo](README.md#research-by-question) where overlapping photographs show detail behind a poor depth measurement. Keep the original camera intrinsics, poses, exposure and depth confidence with each observation.

1. Sweep candidate depths along the reference ray. Sampling uniformly in inverse depth gives finer spacing near the camera. Reproject the neighborhood into several calibrated views. Zero-mean normalized cross-correlation measures how well local texture matches despite changes in brightness.
2. Check local contrast and require a peak away from the ends of the sweep. Repeated patterns can give several good matches. Reject ambiguous peaks or seek another angle. Compare the estimated position with independent depth measurements and with estimates from other reference views separated in space.
3. Fuse accepted samples in world coordinates. Preserve the source image IDs and depth support. Use the local surface orientation for siding and trim. Keep leaves separate when their neighbors lie on different depth layers. Mark unsupported extensions as generated.
4. Refit color with the original foreground and background in place. Reproject from both ends of the intended walk. Inspect boundaries for cut-off boards, doubled posts, missing trim and texture that stays fixed on the glass. Transition into the existing surface across a measured overlap, keeping the actual silhouette sharp.
5. Reserve a second set of cameras if an evaluation photograph becomes a source. Keep the old image in the comparison as a fitting example. Report how the evaluation set changed.
