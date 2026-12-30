# Repair a room in a Gaussian splat

In one interior scan, the next room showed through the wall beside a tiled stove. The books looked smeared, but a metal kettle on the window table still had a distinct outline. A useful repair had to close the wall from several angles and preserve that outline.

## 1. Save the failing views

Use **Copy view** before moving the camera. Keep the selected splat artifact, the camera track artifact, the viewport dimensions and the camera link. The graph checkpoint can be newer than the visible splat.

The [camera link](../../cmd/spheredim-viewer/src/panels/cameraLink.ts) encodes the eye position, target and vertical field of view in degrees as `camera=x,y,z,tx,ty,tz,fov`. Keep the up axis and aspect ratio fixed when comparing renders. A free camera can move indoors while the selected track still says “garden”.

Save one view of the defect, one across its edge and one of nearby detail worth protecting. For each, move the eye and target together 25 cm left and right along the camera’s horizontal axis. This changes which surfaces are visible while keeping the viewing direction fixed. A patch that looks solid head-on can open up from the side.

## 2. Find photos that actually see the surface

Search all registered cameras. For this room, sorting by `angle_degrees + 32 × distance_metres` gave useful starting frames. The angle is between the two viewing directions. The weight is a heuristic. Inspect different visits and check the opposite side of the wall too.

Use **Reference → Source** to check the door state and physical details. [Aligned](../../cmd/spheredim-viewer/src/panels/referenceProjection.ts) compensates for rotation only. A nearby object can shift relative to the background when the camera moves. That shift alone is weak evidence of a pose error.

For a more direct visibility check, pick a world point `X` on the suspected surface. With a camera-to-world rotation `R`, camera centre `C` and intrinsics `K` in the OpenCV convention, compute

```text
q = transpose(R) × (X − C)
h = K × q
pixel = (h.x / h.z, h.y / h.z)
```

Discard points behind the camera or outside the image. Map the pixel to the registered depth image at its own resolution. Compare axial depth in metres with `q.z`. Skip invalid and low-confidence samples. If measured depth falls well short of the point, something closer blocks the view. In this room the stove hid much of the door in nearby photos.

- If several fixed edges shift together, check the camera poses and calibration against feature matches across visits.
- If the frame agrees but the door moves, separate the door states or mask the moving part.
- If few rays reach the surface, treat its appearance as uncertain. Extra training cannot recover detail the cameras never saw.

## 3. Test the camera correction separately

Match static features such as tile corners across visits. Back-project each match with its measured depth and adjust the cameras to bring observations of the same point together. Allow more uncertainty along the depth ray. Penalise large changes to the original image positions so a few bad matches cannot easily pull a camera away from its neighbours.

Reserve whole feature tracks for testing. Project each reserved point into another photo and measure the distance to its observed pixel. Across the house, median error on revisits fell from 5.19 to 3.93 pixels. Several short refits still lost texture. That was the reason to try a fresh local reconstruction.

## 4. Fit a wider area than you replace

Reserve comparison photos before selecting depth seeds or training. For a stronger test, exclude entire visits from the camera solve and the original model too.

The wider trial used 353 photos including the adjoining room. We back-projected confident depth samples between 0.2 and 5.2 m, rejected sharp depth jumps and sampled 12 mm voxels to obtain 950,000 seeds. We kept the house coordinate system fixed and trained for 9,100 steps, reaching full resolution after the first fifth.

A denser trial with 9 mm voxels gave grainier coats and a less stable door. Across 18 common comparison photos, mean structural similarity (SSIM) fell from 0.754 to 0.679. Photo selection, training duration and suppression of stray splats also changed, so this comparison cannot isolate voxel size.

We kept the wider fit within a room boundary and excluded the tabletop. We replaced old splats within 31 mm of new centres and cleared the leaking corner separately. Elsewhere we retained the old coverage. In two thin gaps we widened and reoriented 208 learned splats along the wall, preserving their centres and colours. This interpolates coverage and can soften detail.

## 5. Check what got worse

We compared CPU renders at 480 × 360 against 22 reserved photos using a 6.5 m crop. The original used its original poses. The repair used refined poses and a newer base model.

| Mean across photos | Original | Repair |
| --- | ---: | ---: |
| SSIM, higher is better | 0.682 | 0.754 |
| Absolute RGB error on a 0–255 scale, lower is better | 19.19 | 14.77 |
| Pixels with accumulated opacity below 0.8 | 3.58% | 4.84% |

SSIM improved in 15 of 22 views. Earlier fitting and camera estimation had access to these photos. The scores measure the combined change and serve as regression checks.

More pixels had low opacity. To check whether the crop caused this, render the full scene at the four cameras with the largest increases. In this example the increases persisted. The clearest case was the view down at the door mat, where the share rose from 7.1% to 14.9%. The door blocked the neighbouring room more convincingly, but the lower panel still looked soft. Opacity alone cannot tell whether the right surface is visible.

Keep the repair as a separate preview. Compare the saved views, sideways offsets and reverse angles in the viewer after paging settles. Record the source artifact, pose version, selected frames, replacement boundary, rejected alternatives and comparison renders in the project work log so the next pass can reproduce the decision.
