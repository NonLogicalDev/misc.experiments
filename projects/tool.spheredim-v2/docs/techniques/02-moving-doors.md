# Separate two door positions in aligned point clouds

The porch door appeared half transparent from the garden. One scan captured the door closed and another captured it open. Both sets of points were visible in the combined view. Moving a whole scan to line up the door would also move the walls.

## Check the frame first

1. Save the camera link, the layer inputs and their transforms. In **Layers**, show one scan at a time. Compare the jambs, threshold and nearby window frames from the same position. If those edges also split, check the camera poses and scan alignment before removing points.
2. Use **Radar** to find photos from both visits. The [ranking](../../cmd/spheredim-viewer/src/scene/poseRadar.ts) uses squared distance in metres plus the squared angle between viewing directions divided by 45° squared. A camera 1 m away looking straight ahead ties one at your position looking 45° away. A wall can still block the view. Check **Reference → Source** for the door itself.
3. Look at the points from above and from the front. A closed leaf makes a thin strip across the opening in plan view. An open leaf extends from one jamb. Check where the two strips meet before deciding which points to keep.

## Keep one state

In the porch example, the garden photo at frame 4044 showed the door shut. The later interior photo at frame 4062 showed the door swung inward. The third scan contributed no points in the clear part of the opening. We kept the open state so the viewer could look through the doorway from either side.

Use the [layer transform](../../cmd/spheredim-viewer/plugins/scene/pointLayers.ts) to express each point in world coordinates, then measure it along the wall, perpendicular to it and vertically. Bound the closed leaf in those axes. Keep the sill and lintel outside the box. Narrow the selection near the jambs using the observed wood color. Inspect the rejected points separately because dark trim and shadows can match the door.

Apply the selection only to the scan that contains the unwanted state. Write the surviving rows in their original order and local coordinates. Save the input artifact, transform, selection bounds and counts alongside the result. Change only that layer’s point binding. Applying the transform to the saved coordinates would make the viewer transform them twice.

## Verify the opening

- Render all layers from the original camera and again 31 cm to either side. Check both jambs, the threshold, the open leaf and the sightline into the room. Toggle the interior layer off. An empty opening is expected because that layer contains the open door.
- Count points in a smaller box inside the clear opening. Here the garden count fell from 2,755 to zero. The wider selection removed 6,347 points. All 2,095,506 retained rows kept their original positions and colors.
- Check the Gaussian splat separately. Changing a point layer leaves existing splats untouched. For a [local refit](01-local-splat-repair.md), exclude conflicting observations of the moving leaf and inspect both sides of the exit. A bright smear may be excess opacity in front of the opening. Removing too much can erase the frame.
