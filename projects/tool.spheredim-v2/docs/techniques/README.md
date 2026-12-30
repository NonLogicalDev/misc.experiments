# SphereDim reconstruction techniques

Start from the failure you can reproduce. Save the artifact and camera before changing either. These guides cover the viewer, offline diagnostics and proposed fitting experiments. A paper or proposed experiment here does not imply a built-in viewer feature.

| What you see or need | Where to start |
| --- | --- |
| A missing wall, blurred object or damaged room | [Repair a room in a Gaussian splat](01-local-splat-repair.md) |
| Two positions of an object across scans | [Separate moving doors](02-moving-doors.md) |
| Several reconstructions in a common coordinate frame | [Compare reconstructions on a USD stage](03-usd-scenes.md) |
| A hole that appears solid only from one direction | [Check coverage and depth](04-splat-coverage.md) |
| Correct shape but wrong color as the camera moves | [Compare with source photographs](05-directional-photo-checks.md) |
| Haze or detached fragments obscuring a surface | [Measure foreground opacity and depth entropy](06-foreground-occlusion.md) |
| Good photographs but poor free views | [Check the whole scene and test drift from measured surfaces](06-foreground-occlusion.md#check-a-whole-scene-away-from-the-capture-path) |
| Removing fog leaves holes or makes the reverse view worse | [Compare the original, removal alone and local repair](06-foreground-occlusion.md#test-haze-and-detached-specks-separately) |
| Sparse points or a replacement that stands out | [Recover and blend a physical surface](07-surface-reconstruction.md) |
| Missing views, flat lighting or reflections that appear painted on | [Render training views in Blender Cycles](08-cycles-training-views.md) |
| A repair needs to be inspected separately from its surroundings | [Show or hide scene features](09-scene-features.md) |
| Dual-lens video from an Insta360 X5 | [Reconstruct a scene from Insta360 X5 video](10-insta360-x5.md) |
| Detail visible in the video but missing from the splat | [Test adjacent frames and measure recovered detail](10-insta360-x5.md#recover-detail-from-adjacent-frames) |

## Research by question

- **Where is the surface?** [COLMAP reconstruction guidance](https://colmap.github.io/faq.html) covers known poses and triangulation. [Multi-Scale Geometric Consistency Guided Multi-View Stereo](https://openaccess.thecvf.com/content_CVPR_2019/papers/Xu_Multi-Scale_Geometric_Consistency_Guided_Multi-View_Stereo_CVPR_2019_paper.pdf#page=5) addresses low-texture depth. [Adaptive Non-Rigid Inpainting of 3D Point Cloud Geometry](https://arxiv.org/abs/1804.10422) studies transfer from repeated shapes.
- **How should the representation fit the surface?** Compare [3D Gaussian Splatting](https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/) with [2D Gaussian Splatting](https://arxiv.org/abs/2403.17888) for the distinction between volumetric ellipsoids and surface disks.
- **Which Gaussians should change?** [CleanGS](https://arxiv.org/abs/2601.00913) uses complementary views for cleanup. [Gaussian Grouping](https://arxiv.org/abs/2312.00732) studies selecting and editing objects in 3D.
- **How can missing views agree?** [SplatFill](https://arxiv.org/abs/2509.07809) uses depth-guided inpainting. [RI3D](https://arxiv.org/abs/2503.10860) separates visible repair and unseen content. [IMFine](https://arxiv.org/abs/2503.04501) uses geometry-guided refinement. [GaussCtrl](https://arxiv.org/abs/2403.08733) addresses consistency during text-driven edits.
- **Why do highlights look wrong?** [GS-IR](https://arxiv.org/abs/2311.16473) studies material and illumination estimation. [3D Gaussian Splatting with Deferred Reflection](https://arxiv.org/abs/2404.18454) examines view-dependent reflections. Blender documents [environment lighting](https://docs.blender.org/manual/en/latest/render/lights/world.html) and [render passes](https://docs.blender.org/manual/en/latest/render/layers/passes.html).
