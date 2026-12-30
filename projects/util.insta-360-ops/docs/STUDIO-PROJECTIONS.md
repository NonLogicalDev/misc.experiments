# Comparing Viewer lenses with Insta360 Studio

Viewer and Studio share some [preset names](https://onlinemanual.insta360.com/studio/en-us/operation-guide/edit-function/adjust-the-perspective).
They use different projection controls. Viewer assigns a fixed mapping to each [lens](../src/viewer/src/lens.rs).
Studio looks up parameters by camera, capture type and aspect ratio, then configures a renderer that can blend mappings.

## What Studio stores

For X5 sensor 06C in Sphere mode, the following values come from the two leading fields of each row in
`resource/fov_distance_table2.json` inside Studio's `Contents/Resources/resource.rcc`.
Each cell gives the initial angle parameter in degrees and the distance parameter after division by 800.

| Preset | 16:9 video | 16:9 photo | Viewer starting FOV |
| --- | --- | --- | --- |
| Dewarp | 100°, 0.40 | 99°, 0.55 | 110° |
| MegaView | 88°, 0.95 | 88°, 0.95 | 135° |
| Ultra Wide (Super) | 79°, 0.95 | 79°, 0.95 | 155° |
| Tiny Planet | 130°, 1.00 | 130°, 1.00 | 300° |

Tiny Planet uses the general Sphere rows here. The other rows have an explicit 16:9 key.
Studio's angles are inputs to further math. Comparing them directly to Viewer's long-edge FOV would be misleading.
For instance, the 16:9 MegaView and Ultra Wide rows share a distance value but start with different angles.
In Viewer they use different curves, even when set to the same FOV.

## Evidence and limits

Inspected Studio 5.9.4 with REA and Zword. Addresses below are virtual addresses in the arm64 slice of
`Contents/MacOS/studio-main`. The universal binary's SHA-256 is
`5c606e361e114a977f586014de6479f7614fda4cf0c28114ab090505b594a7ef`.

- `ViewParam::GetJsonInfo` at `0x10030ebc4` references the second table. `ViewParam::GetValue` at `0x10030f780`
  reads the angle and scales the distance. `GetJsonKeyFromType` at `0x100301b9c` maps Ultra Wide to Super.
- `RenderCommand::SetPaniniAlpha` at `0x1004761ac` calls `Helpers::CalcPaniniAlpha` at `0x1005d5844`.
  This path permits a nonzero Panini contribution for the 16:9 and 2.35:1 aspect codes.
  Image handling also checks model support in `StitchingSettings::UpdateImagePaniniParam` at `0x10042aeb4`.
- `HybridProjectionParam::Build` at `0x1010e79b8` reads projection type, transition, blend weight, distance, FOV
  and aspect. The embedded projection shader can blend coordinates and includes a Panini mapping.

These checks establish which controls exist and how the tables vary. They do not establish the active blend weight
for each shot. Matching individual frames would require the same source, aspect, aim and framing in both renderers.
