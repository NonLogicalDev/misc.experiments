# Check for holes without hiding them behind haze

A wall can look solid because a blurry foreground Gaussian covers it. A well-scanned ceiling can obscure half the room when seen from a few centimetres below it. Check **visibility, depth and image detail** separately before deciding whether to collect more photographs.

## Freeze the comparison cameras

| View | What to save | What to check |
| --- | --- | --- |
| Recorded | Photo name, track, pose index, camera-to-world matrix, intrinsics and image dimensions | Compare edges, colour and depth at the same pixels. |
| Free | Eye, target, up axis, vertical field of view and aspect ratio | Look through doorways and across flat surfaces. Record foreground obstructions and holes. |
| Lateral | Translate the eye and target together along camera right, keeping orientation fixed | Watch for a gap that opens as an object passes in front of the background. |
| Control | Move a grazing view away from the surface, or keep a nearby detail that already looks good | Distinguish an oversized projected footprint from a defect visible throughout the room. |

Use the same cameras for every candidate. Save the artifact IDs alongside them. A nearby capture is a clue for a free view, never a pixel-aligned target. Exclude evaluation cameras from the new fit. If the base trainer saw those photos, say so. For an independent reconstruction test reserve whole visits before building the base.

## Track where the image comes from

Render front to back. A splat's visible contribution at one pixel is its opacity there multiplied by the transmittance left by all earlier splats. Sum contributions by depth and by splat. A single large contributor close to the camera can explain a veil even when its center sits on the right surface.

In the upstairs experiment we marked opacity below 0.8 as weak coverage. For reliable depth samples we also flagged rendered depth that differed by more than 7 cm plus 4% of the measured range. These are diagnostic thresholds for that scan. Reject invalid measurements and discontinuities before computing the fractions. Inspect glass, fabric and thin objects separately. An average of several layers can fall where there is no physical surface.

- **Too close** means the renderer may be showing a foreground obstruction. Check whether several independent camera rays passed through that position to a deeper surface.
- **Too far or transparent** can mean missing surface support. Inspect neighbouring depths and the raw photos before increasing opacity. A real opening should stay open.
- **High opacity at the wrong depth** can hide a gap. A lower count of weak pixels alone is insufficient.
- **Sharp on the path and blurry from the side** calls for a camera and footprint check. Test the [local repair procedure](01-local-splat-repair.md) before raising resolution.

## Try the smallest supported repair

1. Fit exposure differences on opaque regions with agreeing depth. Accumulate bounded colour residuals in proportion to visible contribution. Limit the influence of any one close-up.
2. Raise opacity only on existing splats with repeated depth agreement and visible gaps. Reduce it for repeated free-space conflicts. Compare the two changes separately.
3. For a large Gaussian viewed edge-on, split along its longest axis. Two equally weighted children with widths scaled by `s` and offsets of `±sqrt(1-s²)` parent standard deviations preserve the first two moments along that axis. Copy the learned directional colours. Recheck opacity after compositing, which is nonlinear.
4. If board texture smears during flattening, retain small offsets and move centers along the observed camera rays. Check raised trim, cords, lamp mounts and surface thickness. A thinner distribution can still be in the wrong place.
5. Repeat the comparison on the whole scene. A crop can remove the room beyond a doorway or the garden beyond a window. Inspect the final paged viewer separately.

## Guidance during a future scan

Keep a capture map separate from the rendered image. For each small surface patch, record which independent camera positions saw it, the spread of viewing directions, image sharpness, pixel footprint, exposure and depth agreement. Repeated frames from one location should not count as new angles. A repair must never increase the recorded coverage.

A capture guide could ask the operator to step sideways when the only observations come from the same direction, move closer when detail occupies too few pixels, or return to a known doorway when neighbouring surfaces disagree together. Where several clear photos already agree, flag the reconstruction for review. Keep unobserved space unknown until a real measurement reaches it. These are proposed capture cues, not validated thresholds for a phone.
