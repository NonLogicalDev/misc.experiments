import tempfile
import unittest
from pathlib import Path

from training_job import training_job


class TrainingJobTest(unittest.TestCase):
    def test_loss_trend_and_restart(self):
        def row(step, metrics):
            return f"step {step}/9000 (1%) splats 50 [elapsed 00:00:01 | ETA --:--] {metrics}\r"

        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "trainer.log"
            state = dict(status="running", current=4001, total=9000)
            start = row(1, "rgb_loss=0.32 ssim=0 psnr=0")
            trend = "".join(row(1 + i * 200, f"rgb_loss={30-i}e-3") for i in range(1, 21))
            log.write_text(start + trend + row(4201, "rgb_loss=0.6"))
            loss = training_job(state, log, "Fit")["loss"]
            self.assertEqual(len(loss["samples"]), 20)
            self.assertAlmostEqual(loss["samples"][-1]["smoothed"], .0145)
            self.assertAlmostEqual(loss["deltaPer1000"], -.005)
            log.write_text(trend + start + row(101, "rgb_loss=NaN") +
                           row(201, "rgb_loss=1e999") + row(301, "rgb_loss=0.07 ssim=.6"))
            loss = training_job(state, log, "Fit")["loss"]
            self.assertIsNone(loss["deltaPer1000"])
            self.assertEqual(loss["samples"], [dict(step=301, value=.07, smoothed=.07)])

    def test_recorded_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "trainer.log"
            state = dict(status="running", current=101, total=300, elapsed_seconds=16)
            self.assertEqual(training_job(state, log, "Fit"), dict(log="Fit", elapsedSeconds=16))
            log.write_text("Devices:\n * [0] Example GPU (integrated)\n"
                           "step 1/300 (0%) splats 20 [elapsed 00:00:01 | ETA --:--]\r"
                           "step 101/300 (33%) splats 40 [elapsed 00:00:16.14 | ETA 00:01:00.5]\n"
                           "step 201/300 (67%) splats 45 [elapsed 00:00:17 | ETA 00:00:29]\n"
                           "step 2/3 (67%) splats 90 [elapsed 00:00:05 | ETA 00:00:04]\n"
                           "step 102/300 (34%) splats 100 [elapsed 00:00:17 | ETA ")
            job = training_job(state, log, "Fit", checkpoint=100, save_every=100, resolution=(64, 32))
            self.assertEqual(job, dict(log="Fit", gpu="Example GPU", resolution=[64, 32],
                                       checkpoint=100, nextPreview=200, splats=40, elapsedSeconds=16,
                                       etaSeconds=60, samples=[dict(step=1, splats=20), dict(step=101, splats=40)]))
            for status in ("complete", "error", "cancelled"):
                job = training_job(dict(state, status=status), log, "Fit", save_every=100)
                self.assertNotIn("etaSeconds", job)
                self.assertNotIn("nextPreview", job)
                self.assertNotIn("checkpoint", job)

    def test_bounded_series(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "trainer.log"
            log.write_text("".join(f"step {i}/1001 (50%) splats {i} [elapsed 00:00:01 | ETA --:--]\n"
                                   for i in range(1, 1001)))
            job = training_job(dict(status="running", current=1000, total=1001), log, "Fit", save_every=300)
            self.assertEqual(job["nextPreview"], 1001)
            self.assertEqual(job["samples"][-1]["step"], 1000)
            self.assertLessEqual(len(job["samples"]), 257)
            self.assertNotIn("etaSeconds", job)
