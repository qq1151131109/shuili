import unittest

from server import evaluate_threshold


class AlertTests(unittest.TestCase):
    def test_unreadable_is_unknown_even_with_old_or_spurious_value(self):
        self.assertEqual(evaluate_threshold({"status": "unreadable", "level_m": 9}, 1), "unknown")

    def test_threshold_exceeded_and_equal_are_distinct(self):
        result = {"status": "estimated", "level_m": 0.36}
        self.assertEqual(evaluate_threshold(result, 0.35), "exceeded")
        self.assertEqual(evaluate_threshold(result, 0.36), "below")


if __name__ == "__main__":
    unittest.main()
