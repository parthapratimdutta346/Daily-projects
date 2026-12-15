"""CORS-enabled Python REST API + React static host for LifeLens."""

from __future__ import annotations

import json
import mimetypes
import os
import re
from dataclasses import asdict
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import pandas as pd

from lifelens.insight_engine import answer_question, compute_period_diagnostics
from lifelens.ml_engine import (
    GoalPredictor,
    cluster_behaviour_patterns,
    forecast_productivity_and_expenses,
)
from lifelens.storage import LifeLensStore

FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"


def build_dashboard_payload(store: LifeLensStore) -> dict[str, Any]:
    """Compute complete LifeLens ML, clustering, forecasting, and journal payload."""
    logs_df = store.get_daily_logs_df()
    goals_df = store.get_goals_df()
    decisions_df = store.get_decisions_df()

    predictor = GoalPredictor()
    model_metrics = predictor.fit(logs_df, goals_df)
    clustered_df, cluster_summary_df = cluster_behaviour_patterns(logs_df)
    forecast_res = forecast_productivity_and_expenses(logs_df, horizon_days=14)
    diagnostics = compute_period_diagnostics(logs_df, decisions_df)

    logs_records = []
    if not clustered_df.empty:
        tmp = clustered_df.copy()
        tmp["log_date"] = tmp["log_date"].dt.strftime("%Y-%m-%d")
        logs_records = tmp.to_dict(orient="records")

    goals_records = []
    if not goals_df.empty:
        for _, row in goals_df.iterrows():
            item = row.to_dict()
            item["created_at"] = str(item.get("created_at", ""))
            pred = predictor.predict_goal(item, logs_df)
            item["prediction"] = asdict(pred)
            goals_records.append(item)

    decisions_records = []
    if not decisions_df.empty:
        tmp_d = decisions_df.copy()
        tmp_d["decision_date"] = tmp_d["decision_date"].astype(str)
        decisions_records = tmp_d.to_dict(orient="records")

    forecast_df = forecast_res.get("forecast_df", pd.DataFrame())
    forecast_records = []
    if not forecast_df.empty:
        tmp_f = forecast_df.copy()
        tmp_f["log_date"] = tmp_f["log_date"].dt.strftime("%Y-%m-%d")
        forecast_records = tmp_f.to_dict(orient="records")

    return {
        "database": store.backend_name,
        "model_metrics": model_metrics,
        "diagnostics": diagnostics,
        "logs": logs_records,
        "clusters": cluster_summary_df.to_dict(orient="records") if not cluster_summary_df.empty else [],
        "goals": goals_records,
        "decisions": decisions_records,
        "forecast": {
            "productivity_trend": forecast_res.get("productivity_trend", "Stable"),
            "expense_trend": forecast_res.get("expense_trend", "Stable"),
            "avg_forecast_productivity": forecast_res.get("avg_forecast_productivity", 0),
            "avg_forecast_expenses": forecast_res.get("avg_forecast_expenses", 0),
            "series": forecast_records,
        },
        "default_insight": answer_question(
            "Why was my productivity lower this month?",
            logs_df,
            goals_df,
            decisions_df,
        ),
    }


def create_handler(store: LifeLensStore) -> type[BaseHTTPRequestHandler]:
    """Build an HTTP handler serving LifeLens JSON endpoints and built React assets."""

    class LifeLensHandler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload, default=str).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(body)

        def _send_static(self, file_path: Path) -> None:
            data = file_path.read_bytes()
            mime, _ = mimetypes.guess_type(str(file_path))
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", mime or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_OPTIONS(self) -> None:
            self._send_json(HTTPStatus.NO_CONTENT, {})

        def do_GET(self) -> None:
            path = urlparse(self.path).path

            if path == "/api/health":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "status": "ok",
                        "database": store.backend_name,
                        "models": ["XGBClassifier", "RandomForestClassifier", "KMeans", "RidgeTimeSeries"],
                    },
                )
                return

            if path == "/api/dashboard":
                self._send_json(HTTPStatus.OK, build_dashboard_payload(store))
                return

            if not path.startswith("/api/") and FRONTEND_DIST.exists():
                rel = path.lstrip("/") or "index.html"
                candidate = (FRONTEND_DIST / rel).resolve()
                if candidate.is_file() and str(candidate).startswith(str(FRONTEND_DIST.resolve())):
                    self._send_static(candidate)
                    return
                index_file = FRONTEND_DIST / "index.html"
                if index_file.is_file():
                    self._send_static(index_file)
                    return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

        def do_POST(self) -> None:
            path = urlparse(self.path).path
            try:
                body = self._read_json()
            except json.JSONDecodeError:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body"})
                return

            if path == "/api/seed":
                store.seed_demo_data(force=True)
                self._send_json(HTTPStatus.OK, build_dashboard_payload(store))
                return

            if path == "/api/logs":
                try:
                    store.upsert_daily_log(
                        log_date=str(body["log_date"]),
                        sleep_hours=float(body["sleep_hours"]),
                        deep_work_hours=float(body["deep_work_hours"]),
                        exercise_mins=int(body["exercise_mins"]),
                        screen_distraction_hours=float(body["screen_distraction_hours"]),
                        mood_score=int(body["mood_score"]),
                        productivity_score=int(body["productivity_score"]),
                        expenses=float(body["expenses"]),
                        notes=str(body.get("notes", "")),
                    )
                except (KeyError, ValueError) as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._send_json(HTTPStatus.CREATED, build_dashboard_payload(store))
                return

            if path == "/api/goals":
                try:
                    store.add_goal(
                        title=str(body["title"]),
                        category=str(body.get("category", "Career")),
                        weekly_hours_committed=float(body["weekly_hours_committed"]),
                        streak_days=int(body.get("streak_days", 3)),
                        difficulty=int(body.get("difficulty", 3)),
                        status=str(body.get("status", "active")),
                    )
                except (KeyError, ValueError) as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._send_json(HTTPStatus.CREATED, build_dashboard_payload(store))
                return

            goal_status_match = re.fullmatch(r"/api/goals/(\d+)/status", path)
            if goal_status_match:
                gid = int(goal_status_match.group(1))
                status = str(body.get("status", "achieved"))
                store.update_goal_status(gid, status)
                self._send_json(HTTPStatus.OK, build_dashboard_payload(store))
                return

            if path == "/api/goals/simulate":
                logs_df = store.get_daily_logs_df()
                goals_df = store.get_goals_df()
                predictor = GoalPredictor()
                predictor.fit(logs_df, goals_df)
                pred = predictor.predict_goal(
                    {
                        "title": body.get("title", "Simulated Goal"),
                        "weekly_hours_committed": float(body.get("weekly_hours_committed", 8)),
                        "streak_days": int(body.get("streak_days", 5)),
                        "difficulty": int(body.get("difficulty", 3)),
                    },
                    logs_df,
                )
                self._send_json(HTTPStatus.OK, {"prediction": asdict(pred)})
                return

            if path == "/api/decisions":
                try:
                    store.add_decision(
                        decision_date=str(body["decision_date"]),
                        category=str(body.get("category", "Productivity")),
                        title=str(body["title"]),
                        chosen_option=str(body["chosen_option"]),
                        expected_outcome=str(body.get("expected_outcome", "")),
                    )
                except (KeyError, ValueError) as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._send_json(HTTPStatus.CREATED, build_dashboard_payload(store))
                return

            dec_outcome_match = re.fullmatch(r"/api/decisions/(\d+)/outcome", path)
            if dec_outcome_match:
                did = int(dec_outcome_match.group(1))
                store.update_decision_outcome(
                    decision_id=did,
                    actual_outcome=str(body.get("actual_outcome", "")),
                    outcome_rating=int(body.get("outcome_rating", 3)),
                    lessons_learned=str(body.get("lessons_learned", "")),
                )
                self._send_json(HTTPStatus.OK, build_dashboard_payload(store))
                return

            if path == "/api/ask":
                question = str(body.get("question", "")).strip()
                if not question:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "question is required"})
                    return
                logs_df = store.get_daily_logs_df()
                goals_df = store.get_goals_df()
                decisions_df = store.get_decisions_df()
                answer = answer_question(question, logs_df, goals_df, decisions_df)
                self._send_json(HTTPStatus.OK, {"question": question, "answer": answer})
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})

    return LifeLensHandler


def run_server(host: str = "127.0.0.1", port: int = 8000) -> None:
    store = LifeLensStore()
    store.seed_demo_data()
    server = ThreadingHTTPServer((host, port), create_handler(store))
    print(f"LifeLens API server listening on http://{host}:{port} (database={store.backend_name})")
    server.serve_forever()


if __name__ == "__main__":
    default_host = "0.0.0.0" if os.environ.get("PORT") else "127.0.0.1"
    run_server(
        host=os.environ.get("LIFELENS_HOST") or default_host,
        port=int(os.environ.get("PORT") or os.environ.get("LIFELENS_PORT") or "8000"),
    )
