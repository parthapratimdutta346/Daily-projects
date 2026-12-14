"""Unit and end-to-end tests for LifeLens Personal Decision Intelligence."""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.request
from datetime import date
from http.server import ThreadingHTTPServer
from pathlib import Path

from backend.server import create_handler
from lifelens.insight_engine import answer_question, compute_period_diagnostics
from lifelens.ml_engine import (
    GoalPredictor,
    cluster_behaviour_patterns,
    forecast_productivity_and_expenses,
)
from lifelens.storage import LifeLensStore


class TestLifeLens(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "lifelens_test.db"
        self.store = LifeLensStore(db_path=self.db_path)
        self.store.seed_demo_data(reference_date=date(2026, 12, 14), force=True)

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_seeded_data_and_crud(self) -> None:
        logs = self.store.get_daily_logs_df()
        goals = self.store.get_goals_df()
        decisions = self.store.get_decisions_df()

        self.assertEqual(len(logs), 45)
        self.assertGreaterEqual(len(goals), 5)
        self.assertGreaterEqual(len(decisions), 4)

        goal_id = self.store.add_goal("Complete Python Package", "Career", 10.0, 7, 3)
        self.assertGreater(goal_id, 0)
        self.store.update_goal_status(goal_id, "achieved")
        updated_goals = self.store.get_goals_df()
        row = updated_goals[updated_goals["id"] == goal_id].iloc[0]
        self.assertEqual(row["status"], "achieved")

    def test_xgboost_and_random_forest_goal_predictor(self) -> None:
        logs = self.store.get_daily_logs_df()
        goals = self.store.get_goals_df()
        predictor = GoalPredictor()
        metrics = predictor.fit(logs, goals)

        self.assertGreater(metrics["xgb_train_accuracy"], 70.0)
        self.assertGreater(metrics["rf_train_accuracy"], 70.0)

        strong_goal = {"title": "Daily Coding", "weekly_hours_committed": 14.0, "streak_days": 20, "difficulty": 2}
        weak_goal = {"title": "Hard Unfunded Goal", "weekly_hours_committed": 1.5, "streak_days": 0, "difficulty": 5}

        pred_strong = predictor.predict_goal(strong_goal, logs)
        pred_weak = predictor.predict_goal(weak_goal, logs)

        self.assertGreater(pred_strong.ensemble_probability, pred_weak.ensemble_probability)
        self.assertEqual(pred_strong.verdict, "Likely to Achieve")

    def test_behaviour_clustering_and_timeseries_forecasting(self) -> None:
        logs = self.store.get_daily_logs_df()
        clustered, summary = cluster_behaviour_patterns(logs)
        self.assertEqual(len(clustered), 45)
        self.assertEqual(len(summary), 3)
        self.assertIn("Peak Flow Days", set(summary["pattern_name"]))

        forecast = forecast_productivity_and_expenses(logs, horizon_days=14)
        self.assertEqual(len(forecast["forecast_df"]), 14)
        self.assertIn(forecast["productivity_trend"], ("Improving", "Declining", "Stable"))

    def test_natural_language_question_explains_productivity_dip(self) -> None:
        logs = self.store.get_daily_logs_df()
        goals = self.store.get_goals_df()
        decisions = self.store.get_decisions_df()

        diag = compute_period_diagnostics(logs, decisions)
        self.assertTrue(diag["enough_data"])
        self.assertLess(diag["deltas"]["productivity_score"]["change"], 0)

        explanation = answer_question(
            "Why was my productivity lower this month?",
            logs,
            goals,
            decisions,
            use_llm=False,
        )
        self.assertIn("lower", explanation)
        self.assertIn("Deep Work", explanation)
        self.assertIn("Sleep", explanation)
        self.assertIn("Screen Distraction", explanation)
        self.assertIn("Decision Journal Factors", explanation)

    def test_rest_api_endpoints_and_simulator(self) -> None:
        server = ThreadingHTTPServer(("127.0.0.1", 0), create_handler(self.store))
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        try:
            with opener.open(f"http://127.0.0.1:{port}/", timeout=5) as resp:
                html = resp.read().decode("utf-8")
                self.assertEqual(resp.status, 200)
                self.assertIn("LifeLens", html)

            with opener.open(f"http://127.0.0.1:{port}/api/health", timeout=5) as resp:
                health = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(resp.status, 200)
                self.assertEqual(health["status"], "ok")

            with opener.open(f"http://127.0.0.1:{port}/api/dashboard", timeout=10) as resp:
                dash = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(len(dash["logs"]), 45)
                self.assertEqual(len(dash["clusters"]), 3)
                self.assertEqual(len(dash["forecast"]["series"]), 14)

            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/ask",
                data=json.dumps({"question": "Why was my productivity lower this month?"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with opener.open(req, timeout=5) as resp:
                ask_res = json.loads(resp.read().decode("utf-8"))
                self.assertIn("Deep Work", ask_res["answer"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
