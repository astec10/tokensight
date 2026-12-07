import unittest
from datetime import date

from tokensight_baseline import Baseline, evaluate, split


def sample(number=1, **overrides):
    return {
        "request_id": str(number), "family": str(number), "date": "2026-11-01",
        "provider": "fixture", "protocol": "synthetic", "model": "model-a",
        "usage_semantics": "generated", "input_bytes": 100, "max_output_tokens": 512,
        "status": "succeeded", "usage_source": "provider_reported",
        "output_tokens": 100 + number, "limit_reached": False, **overrides,
    }


class BaselineTests(unittest.TestCase):
    def test_estimate_and_fallback_are_deterministic(self):
        rows = [sample(i) for i in range(1, 6)]
        prediction = Baseline(rows).predict(sample())
        self.assertEqual(prediction, Baseline(reversed(rows)).predict(sample()))
        self.assertEqual((prediction["p10"], prediction["median"], prediction["p90"]),
                         (101, 103, 105))
        self.assertEqual(Baseline(rows).predict(sample(input_bytes=900))["scope"], "model")

    def test_empty_model_and_usage_semantics_are_isolated(self):
        baseline = Baseline(sample(i) for i in range(5))
        for candidate in (sample(model="other"), sample(usage_semantics="visible")):
            self.assertEqual(baseline.predict(candidate)["status"], "insufficient_data")
        self.assertEqual(Baseline([]).predict(sample())["sample_count"], 0)

    def test_excluded_measurements_do_not_count(self):
        rows = [sample(i) for i in range(4)]
        rows.extend([
            sample(4, output_tokens=None),
            sample(5, usage_source="visible_text_estimate"),
            sample(6, limit_reached=True),
            sample(7, status="cancelled"),
            sample(8, output_tokens=True),
            sample(9, limit_reached=None),
            sample(10, status="failed"),
        ])
        self.assertEqual(Baseline(rows).predict(sample())["sample_count"], 4)

    def test_cutoff_excludes_evaluation_targets_from_training(self):
        rows = [sample(i) for i in range(1, 6)]
        holdout = sample(6, date="2026-11-02", output_tokens=400)
        report = evaluate([holdout, *rows], date(2026, 11, 2))
        self.assertEqual(report["overall"]["model_limit_size"]["bias_tokens"], -297)
        self.assertEqual(report["overall"]["model_limit_size"]["coverage"], 0)

    def test_split_rejects_family_leakage_and_duplicate_requests(self):
        cutoff = date(2026, 11, 2)
        with self.assertRaisesRegex(ValueError, "família"):
            split([sample(), sample(2, family="1", date="2026-11-02")], cutoff)
        with self.assertRaisesRegex(ValueError, "duplicada"):
            split([sample(), sample(date="2026-11-02")], cutoff)


if __name__ == "__main__":
    unittest.main()
