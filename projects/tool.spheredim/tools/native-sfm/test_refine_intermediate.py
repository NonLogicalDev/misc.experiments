import unittest

import cv2
import numpy as np
from scipy.spatial.transform import Rotation

from refine_intermediate import bearings, between, refine, register, track


class TestRegistration(unittest.TestCase):
    def test_interpolation_crosses_wrap(self):
        a, b = [np.column_stack((Rotation.from_euler('z', angle, degrees=True).as_matrix(),
                                 [x, 0., 0.])) for angle, x in [(170, 0), (-170, 4)]]
        np.testing.assert_allclose(between(a, b, .5), [[-1, 0, 0, 2], [0, -1, 0, 0],
                                                        [0, 0, 1, 0]], atol=1e-8)
        with self.assertRaises(ValueError):
            between(a, b, 0.)

    def test_bearings_use_pixel_centers(self):
        rays = bearings([[511.5, 255.5], [767.5, 255.5], [511.5, -.5]], 1024)
        np.testing.assert_allclose(rays, [[0, 0, 1], [1, 0, 0], [0, -1, 0]], atol=1e-8)

    def test_masked_optical_flow(self):
        src = np.random.default_rng(4).integers(0, 255, (256, 512), dtype=np.uint8)
        dst = cv2.warpAffine(src, np.float32([[1, 0, 2], [0, 1, -1]]), (512, 256))
        a = np.full_like(src, 255)
        b = a.copy()
        a[:, :100] = 0
        b[:, 400:] = 0
        xy = np.array([[70, 120], [240, 128], [420, 120]])
        q, keep = track(src, dst, a, b, xy)
        np.testing.assert_array_equal(keep, [False, True, False])
        np.testing.assert_allclose(q[1], [242, 127], atol=.1)

    def test_registration_preserves_a_stationary_rig(self):
        rng = np.random.default_rng(42)
        rig = [(np.eye(3), np.array([0., 0., .04])),
               (np.diag([-1., 1., -1.]), np.array([0., 0., -.04]))]
        poses = np.eye(3, 4)
        views = []
        anchors = []
        for lens, (rotation, offset) in enumerate(rig):
            img = rng.integers(0, 255, (256, 512), dtype=np.uint8)
            views.append([(img, np.full_like(img, 255))] * 3)
            xy = rng.uniform([145, 52], [365, 184], (160, 2))
            xyz = offset + bearings(xy, 512) @ rotation * 3
            anchors.append([((xy + .5) / 2, xyz, np.arange(160) + 160 * lens)] * 2)
        pose, check = register(poses, poses, .5, rig, views, anchors, 256)
        np.testing.assert_allclose(pose, poses, atol=1e-5)
        self.assertTrue(all(item["after"] < .001 for item in check))

    def test_fit_uses_both_offsets_and_excludes_validation_landmarks(self):
        rng = np.random.default_rng(4)
        rig = [(np.eye(3), np.array([0, 0, .04])),
               (np.diag([-1., 1., -1.]), np.array([0, 0, -.04]))]
        ids = np.arange(600)
        lens = ids % 2
        rays = rng.normal(size=(len(ids), 3))
        rays[:, 2] = 1.
        rays /= np.linalg.norm(rays, axis=1, keepdims=True)
        xyz = np.stack([rig[i][1] + ray @ rig[i][0] * depth for i, ray, depth
                        in zip(lens, rays, rng.uniform(.5, 10, len(ids)))])
        initial = np.column_stack((Rotation.from_rotvec([.01, -.01, .02]).as_matrix(),
                                   [.02, .01, .01]))
        rays[ids % 5 == 0] = [0, 1, 0]
        pose, metrics = refine(initial, rig, xyz, rays, lens, ids, 4096)
        np.testing.assert_allclose(pose, np.eye(3, 4), atol=1e-7)
        self.assertTrue(all(row["after"] > 100 for row in metrics))
        with self.assertRaises(ValueError):
            refine(initial, rig, xyz, rays, lens * 0, ids, 4096)


if __name__ == "__main__":
    unittest.main()
