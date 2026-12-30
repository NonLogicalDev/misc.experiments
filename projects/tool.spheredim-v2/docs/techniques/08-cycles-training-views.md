# Render training views in Blender Cycles for missing surfaces

Use this experiment when the photographs constrain a shape but leave some viewing directions uncovered. Keep an editable scene for geometry, materials and lighting. Fit the Gaussian representation to the appearance of that scene together with the real photographs. The generated views describe one plausible reconstruction. They cannot verify hidden details.

A useful first test is a curved metal fixture against a wall. The wall helps establish exposure and camera alignment. A moving highlight on the fixture reveals errors in surface normals, roughness or the reflected environment.

## Align the cameras and the mesh

Reserve spatially separated evaluation cameras before deriving any geometry, textures, environment probes, exposure or lighting from the photographs. If the starting reconstruction already includes them, report a comparison of repairs on that reconstruction. To test generalization, build the inputs again without the reserved photographs.

Read the [SphereDim pose schema](../../proto/spheredim/capture/v1/poses.proto) before importing a raw camera. Its 12 row-major entries describe a 3 × 4 transform. Append the row `[0, 0, 0, 1]`. For a rig, compose `rig_to_world @ camera_to_rig` first. SphereDim uses camera X right, Y down and Z forward. In the same world frame, set Blender's camera matrix to `camera_to_world @ diag(1, -1, -1, 1)` using column vectors. Apply this [camera basis conversion](https://dlr-rm.github.io/BlenderProc/docs/tutorials/camera.html) once. It leaves the camera center fixed. A separate world transform must also apply to the geometry.

1. Import the measured surface, calibrated cameras and a few landmarks distributed in depth. Preserve the transform between the scan and Blender, scene units, image dimensions, principal point and lens model. Use the [USD stage and camera conventions](03-usd-scenes.md) when comparing layers.
2. Project the landmarks back into several photographs. Test objects on opposite sides of the frame and a nearby occlusion edge. A consistent offset suggests a crop or principal point error. A depth-dependent offset suggests an incorrect camera position, scale or registration.
3. Fit an editable mesh to the supported surface. Separate measured faces, extrapolated faces and uncertain silhouettes with material or object IDs. Include nearby occluders, contact surfaces and reflectors. Check a plain diffuse render before refining texture.
4. Select source pixels that see each face. Reject oblique, blurred, clipped or occluded observations. Keep texture provenance. A projected photograph contains shadows and highlights. Using it unchanged as diffuse reflectance under the same lighting can bake the lighting in twice.

## Recover lighting and reflections

**Image-based lighting** uses a directional estimate of incoming light. **Inverse rendering** tries to separate geometry, materials and incident illumination from images. The same observed color can come from different combinations of all three. Hold two fixed when testing the third.

- Render an omnidirectional probe from the scan near the object. Mask the object itself to avoid reflecting its old copy. Retain a confidence map for directions with missing geometry, floating fragments or saturated windows. Check orientation with a known window and a reflective sphere. See Blender's [World Environment](https://docs.blender.org/manual/en/latest/render/lights/world.html).
- Use a rough, low-frequency estimate for diffuse lighting. Retain sharper directions for glossy reflections and let the material roughness control their spread. A conventional photograph saved as a floating-point environment map still lacks radiance above the camera's clipping point. Treat exposure and source strength as estimates.
- A distant environment cannot reproduce parallax from a nearby bookshelf. Place close reflectors and occluders in the scene. Test several probe locations in a large interior. If a separate window light duplicates a bright region in the environment, isolate each contribution before combining them.
- Fit normals to silhouettes and moving reflected features. Use highlight width to adjust roughness and use a diffuse reference to constrain exposure. Keep real variation in brushed metal, worn wood or glass. Measure shadow direction, contact shadow and indirect color against the photographs. See [GS-IR: 3D Gaussian Splatting for Inverse Rendering](https://arxiv.org/abs/2311.16473) and [3D Gaussian Splatting with Deferred Reflection](https://arxiv.org/abs/2404.18454).
- Compare the original projected texture, a diffuse-only rendering and the combined lighting. Isolate any emission used to preserve captured appearance. Record its strength. If highlights remain fixed on a moving camera, look for reflections baked into the texture before increasing light intensity.

## Render one consistent set of observations

Begin with recorded poses and nearby lateral steps. Add oblique views through gaps in coverage. Use one geometry and material state across all cameras. Vary direction enough to test parallax. Avoid generating or evaluating views through walls.

Save a scene-linear master and use a single documented transform to create the trainer's expected color space. Estimate exposure, white balance, lens blur, resampling and noise from real surroundings. Test each adjustment separately. Preserve clean masters so changes in the camera model can be reversed.

| Output | Purpose |
| --- | --- |
| Color, camera intrinsics, transform and dimensions | Reproduce the projection and compare color in the same space |
| Depth, normal, coverage and object masks | Reject hidden samples and supervise the intended layer. Check distance versus axial depth, normal coordinates and transparency handling. |
| Diffuse color, direct and indirect light, glossy response | Identify incorrect texture, missing light transport and baked reflections |
| Source IDs, confidence, exposure and renderer settings | Recreate each sample and separate measurements from inferred appearance |

Blender documents the available [render passes](https://docs.blender.org/manual/en/latest/render/layers/passes.html). Inspect one depth discontinuity and a glossy object in the exported files. Reopen a copy of the saved scene and render every marked camera to verify the camera, world, textures and dependencies survive reload.

## Fit and inspect the Gaussian representation

Follow the [surface reconstruction experiment](07-surface-reconstruction.md). Give real observations authority wherever they agree. Weight synthetic pixels by confidence and use them mainly in uncovered directions. Limit their total contribution per surface so hundreds of nearby synthetic cameras cannot overwhelm one good photograph. Prevent the fit from using synthetic observations as evidence of measured depth or capture coverage.

Compare a model trained on measured views alone, one trained on rendered views alone and a combined fit. Render each at the same withheld real poses and move laterally through the join. If a reflection tracks correctly in Cycles but blurs or swims in the splat, compare normal accuracy and the angular bandwidth of the appearance model. Retain the editable material when low-order spherical harmonics cannot reproduce the reflection.

Keep the mesh, material parameters, probes, camera manifest, image provenance and Gaussian change set independently versioned. A later photograph should be able to replace an inferred face without undoing a verified repair elsewhere.

## Use the editable scene to test alignment

Start with the scene scale. A time sequence can contain many more depth and confidence images than the images selected for structure from motion (SfM). Look up each frame by its capture identifier. For omitted frames, interpolate the local correction from the capture coordinate system to the reconstruction between registered cameras. Compose that correction with the recorded camera motion. Record which transforms were estimated. Check jumps near track boundaries and reject gap crossings. Neighboring frames share sensor errors and often show nearly identical views.

1. Render an overhead slice through Gaussian centers. Select candidates in open space with a clear ray to several parts of each object. Render the Gaussian model from those cameras before opening Blender. Save both the intrinsics and the pose. Include a reverse view and a grazing angle at a boundary. Render the editable model from the same cameras.
2. Use depth to measure distances along each ray. Check whether the sensor stores optical-axis depth or Euclidean range. Triangulate matched feature tracks between other cameras with enough parallax. Reproject their positions into the photo under test. Depth and reprojection residuals have different units. Keep the two distributions separate.
3. Test a small rigid camera correction on several independent solid surfaces. Compare rendered depth derivatives only where the first visible object stays the same. Exclude glass, moving doors, specular highlights and uncertain boundaries. Keep a separate subset of rays for checking the fit. Reject a correction that moves measured landmarks farther from their image positions. One plane alone cannot constrain all six pose parameters.
4. Inspect disagreements by object. If many views see through a proposed wall and both sides show the same shelf, reconstruct the shelves and individual volumes before allowing the wall to affect camera poses. Check an adjacent real support as a control. Label any unsupported completion.
5. Feed the checked mesh back into the Gaussian fit. First restrict color updates to centers near the measured surface with independent depth support. Freeze the rest of the scene as occluders. Next test opacity separately. Moving centers to the mesh can destroy a well registered texture even when the depth fit improves. Compare the original and each candidate from the same photographs and the free cameras. Keep only edits that survive both checks.

Keep a baseline, masks for inferred texture regions, camera conventions, identifiers for the input captures and the digest of the exact model tested. In particular, distinguish a fraction of sampled depths within tolerance from an estimate of visual completeness. See [directional photo checks](05-directional-photo-checks.md), [foreground occlusion](06-foreground-occlusion.md) and [surface reconstruction](07-surface-reconstruction.md).

### Compare one camera at a time

For every captured view, put the photograph, Gaussian rendering and Cycles rendering side by side, in that order. Match the optical center, rotation, principal point, field of view and aspect ratio. Verify projection with points near the corners as well as the image center. Report different sample resolutions. For a free camera with no corresponding photograph, pair the Gaussian and Cycles views and identify the missing reference. Give nearby photographs separate comparisons at their own poses.
