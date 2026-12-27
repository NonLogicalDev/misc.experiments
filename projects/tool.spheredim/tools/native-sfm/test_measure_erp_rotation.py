import cv2
import numpy as np
import unittest

from measure_erp_rotation import measure_erp_rotation


class RotationTests(unittest.TestCase):
    def test_joint_rotation_and_disjoint_holdout(self):
        rng = np.random.default_rng(42)
        h, w = 256, 512
        pairs = []
        for lens in range(2):
            image = rng.integers(0, 256, (h, w), dtype=np.uint8)
            image = cv2.GaussianBlur(image, (3, 3), 0.6)
            prediction = np.roll(image, 4, axis=1)
            mask = np.zeros((h, w), np.uint8)
            mask[12:-12, 12 + lens * 20:w - 12 - (1 - lens) * 20] = 255
            pairs.append((image, prediction, mask))
        result = measure_erp_rotation(pairs, block_size=64, iterations=250)
        assert result['fit_inliers'] > 30
        assert result['held_out']['count'] > 20
        assert result['held_out']['before_median_px'] > 2
        assert result['held_out']['after_median_px'] < 0.1
        assert all(part['fit'] and part['held_out'] for part in result['per_lens'])
        expected = np.array([[np.cos(8*np.pi/w), 0, -np.sin(8*np.pi/w)],
                             [0, 1, 0], [np.sin(8*np.pi/w), 0, np.cos(8*np.pi/w)]])
        np.testing.assert_allclose(result['rotation_prediction_to_truth'], expected, atol=0.002)


    def test_rejects_invalid_and_textureless_inputs(self):
        image = np.zeros((64, 128), np.uint8)
        with self.assertRaisesRegex(ValueError, 'insufficient'):
            measure_erp_rotation([(image, image, np.ones_like(image))])
        with self.assertRaisesRegex(ValueError, 'proper rotation'):
            measure_erp_rotation([(image, image, np.ones_like(image))], [np.zeros((3, 3))])

    def test_opposing_coordinate_frames_and_weak_support(self):
        rng = np.random.default_rng(12)
        image = cv2.GaussianBlur(rng.integers(0, 256, (256, 512), dtype=np.uint8), (3, 3), 0.6)
        mask = np.full_like(image, 255)
        # Opposite local Y axes give opposite pixel shifts for one world rotation.
        pairs = [(image, np.roll(image, dx, axis=1), mask) for dx in (4, -4)]
        transforms = [np.eye(3), np.diag([1, -1, -1])]
        result = measure_erp_rotation(pairs, transforms, block_size=64, iterations=150)
        self.assertFalse(result["limitations"])
        self.assertLess(result["held_out"]["after_median_px"], .1)
        pairs[1] = (image, image, mask*0)
        one = measure_erp_rotation(pairs, transforms, block_size=64, iterations=150)
        self.assertEqual(one["inliers_per_lens"][1], 0)
        self.assertTrue(one["limitations"])


if __name__ == "__main__":
    unittest.main()
