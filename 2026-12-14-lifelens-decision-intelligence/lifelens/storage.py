"""SQLite persistence and realistic demo dataset generator for LifeLens."""

from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Iterator

import numpy as np
import pandas as pd

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "lifelens.db"


class LifeLensStore:
    """SQLite storage for daily activity/expense logs, goals, and decision journal."""

    def __init__(self, db_path: str | Path = DEFAULT_DB_PATH) -> None:
        self.db_path = Path(db_path)
        self.init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()

    def init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS daily_logs (
                    log_date TEXT PRIMARY KEY,
                    sleep_hours REAL NOT NULL,
                    deep_work_hours REAL NOT NULL,
                    exercise_mins INTEGER NOT NULL,
                    screen_distraction_hours REAL NOT NULL,
                    mood_score INTEGER NOT NULL,
                    productivity_score INTEGER NOT NULL,
                    expenses REAL NOT NULL,
                    notes TEXT DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS goals (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    category TEXT NOT NULL,
                    weekly_hours_committed REAL NOT NULL,
                    streak_days INTEGER NOT NULL DEFAULT 0,
                    difficulty INTEGER NOT NULL DEFAULT 3,
                    status TEXT NOT NULL DEFAULT 'active',
                    created_at TEXT NOT NULL DEFAULT CURRENT_DATE
                );

                CREATE TABLE IF NOT EXISTS decisions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    decision_date TEXT NOT NULL,
                    category TEXT NOT NULL,
                    title TEXT NOT NULL,
                    chosen_option TEXT NOT NULL,
                    expected_outcome TEXT NOT NULL,
                    actual_outcome TEXT DEFAULT '',
                    outcome_rating INTEGER DEFAULT 0,
                    lessons_learned TEXT DEFAULT ''
                );
                """
            )
            conn.commit()

    def is_empty(self) -> bool:
        with self._connect() as conn:
            cnt = conn.execute("SELECT COUNT(*) FROM daily_logs").fetchone()[0]
            return int(cnt) == 0

    def seed_demo_data(self, reference_date: date | None = None, force: bool = False) -> None:
        if not force and not self.is_empty():
            return

        if force:
            with self._connect() as conn:
                conn.execute("DELETE FROM daily_logs")
                conn.execute("DELETE FROM goals")
                conn.execute("DELETE FROM decisions")
                conn.commit()

        today = reference_date or date.today()
        rng = np.random.default_rng(2026)

        rows = []
        # 45 days: days 0..29 (prior baseline, strong habits); days 30..44 (recent 15 days with sleep/distraction dip)
        for offset in range(44, -1, -1):
            d = today - timedelta(days=offset)
            is_recent_dip = offset < 15
            is_weekend = d.weekday() >= 5

            sleep = float(np.clip(rng.normal(6.1 if is_recent_dip else 7.4, 0.5), 4.5, 9.0))
            deep_work = float(
                np.clip(
                    rng.normal(2.7 if is_recent_dip else 4.6, 0.65) - (0.8 if is_weekend else 0.0),
                    0.5,
                    8.0,
                )
            )
            exercise = int(
                np.clip(rng.normal(18 if is_recent_dip else 42, 14), 0, 90)
            )
            distraction = float(
                np.clip(rng.normal(3.6 if is_recent_dip else 1.7, 0.55) + (0.5 if is_weekend else 0.0), 0.3, 7.0)
            )
            mood = int(
                np.clip(round(4.5 + 0.55 * sleep + 0.02 * exercise - 0.35 * distraction), 2, 10)
            )
            productivity = int(
                np.clip(
                    round(28 + 8.5 * deep_work + 4.2 * sleep + 0.22 * exercise - 6.5 * distraction + rng.normal(0, 3.0)),
                    20,
                    98,
                )
            )
            expenses = round(
                float(
                    np.clip(
                        450
                        + (380 if is_recent_dip else 120)
                        + (240 if is_weekend else 0)
                        + 85 * distraction
                        + rng.normal(0, 110),
                        120,
                        2800,
                    )
                ),
                2,
            )
            note = (
                "Late-night scrolling & skipped morning workout"
                if is_recent_dip and distraction > 3.4
                else "Focused morning deep-work block"
                if deep_work >= 4.2
                else "Routine workday"
            )
            rows.append(
                (
                    d.isoformat(),
                    round(sleep, 2),
                    round(deep_work, 2),
                    exercise,
                    round(distraction, 2),
                    mood,
                    productivity,
                    expenses,
                    note,
                )
            )

        goals = [
            ("Ship ML Portfolio Project", "Career", 12.0, 14, 3, "achieved"),
            ("Run 150 km in 60 Days", "Health", 5.5, 19, 3, "achieved"),
            ("Complete System Design Prep", "Learning", 9.0, 11, 4, "achieved"),
            ("Keep Monthly Spend Under Budget", "Finance", 2.0, 2, 4, "missed"),
            ("Read 2 Technical Books", "Learning", 3.5, 3, 2, "missed"),
            ("Launch Open-Source CLI Tool", "Career", 10.0, 8, 3, "active"),
            ("Sleep 7.5h Average for 30 Days", "Health", 7.0, 4, 4, "active"),
        ]

        decisions = [
            (
                (today - timedelta(days=34)).isoformat(),
                "Productivity",
                "Batch meetings into afternoon slots",
                "Protect 9 AM - 12 PM for deep work",
                "Higher uninterrupted coding hours",
                "Deep work rose from 3.1h to 4.8h on protected days.",
                5,
                "Morning focus blocks create the largest productivity lift.",
            ),
            (
                (today - timedelta(days=22)).isoformat(),
                "Finance",
                "Subscribed to multiple food delivery passes",
                "Keep convenience delivery subscriptions active",
                "Save time on busy weeknights",
                "Impulse late-night food orders increased monthly spend by ~30%.",
                2,
                "Convenience triggers late-night spending and hurts sleep.",
            ),
            (
                (today - timedelta(days=12)).isoformat(),
                "Health",
                "Switched workout from morning to late evening",
                "Move gym session to 9:30 PM",
                "More flexible mornings",
                "Skipped 60% of evening workouts and slept 1 hour later.",
                1,
                "Evening workouts increased skip rate and reduced next-day focus.",
            ),
            (
                (today - timedelta(days=5)).isoformat(),
                "Career",
                "Added daily 25-minute reading recap",
                "Summarize learnings in markdown notes",
                "Better retention for project architecture",
                "Pending full-month review",
                0,
                "",
            ),
        ]

        with self._connect() as conn:
            conn.executemany(
                """
                INSERT OR REPLACE INTO daily_logs
                (log_date, sleep_hours, deep_work_hours, exercise_mins, screen_distraction_hours, mood_score, productivity_score, expenses, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
            conn.executemany(
                """
                INSERT INTO goals (title, category, weekly_hours_committed, streak_days, difficulty, status)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                goals,
            )
            conn.executemany(
                """
                INSERT INTO decisions (decision_date, category, title, chosen_option, expected_outcome, actual_outcome, outcome_rating, lessons_learned)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                decisions,
            )
            conn.commit()

    def upsert_daily_log(
        self,
        log_date: str,
        sleep_hours: float,
        deep_work_hours: float,
        exercise_mins: int,
        screen_distraction_hours: float,
        mood_score: int,
        productivity_score: int,
        expenses: float,
        notes: str = "",
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO daily_logs
                (log_date, sleep_hours, deep_work_hours, exercise_mins, screen_distraction_hours, mood_score, productivity_score, expenses, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    log_date,
                    sleep_hours,
                    deep_work_hours,
                    exercise_mins,
                    screen_distraction_hours,
                    mood_score,
                    productivity_score,
                    expenses,
                    notes,
                ),
            )
            conn.commit()

    def get_daily_logs_df(self) -> pd.DataFrame:
        with self._connect() as conn:
            df = pd.read_sql_query("SELECT * FROM daily_logs ORDER BY log_date ASC", conn)
        if not df.empty:
            df["log_date"] = pd.to_datetime(df["log_date"])
        return df

    def add_goal(
        self,
        title: str,
        category: str,
        weekly_hours_committed: float,
        streak_days: int,
        difficulty: int,
        status: str = "active",
    ) -> int:
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO goals (title, category, weekly_hours_committed, streak_days, difficulty, status)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (title, category, weekly_hours_committed, streak_days, difficulty, status),
            )
            conn.commit()
            return int(cur.lastrowid)

    def update_goal_status(self, goal_id: int, status: str) -> None:
        with self._connect() as conn:
            conn.execute("UPDATE goals SET status = ? WHERE id = ?", (status, goal_id))
            conn.commit()

    def get_goals_df(self) -> pd.DataFrame:
        with self._connect() as conn:
            return pd.read_sql_query("SELECT * FROM goals ORDER BY id DESC", conn)

    def add_decision(
        self,
        decision_date: str,
        category: str,
        title: str,
        chosen_option: str,
        expected_outcome: str,
        actual_outcome: str = "",
        outcome_rating: int = 0,
        lessons_learned: str = "",
    ) -> int:
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO decisions (decision_date, category, title, chosen_option, expected_outcome, actual_outcome, outcome_rating, lessons_learned)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    decision_date,
                    category,
                    title,
                    chosen_option,
                    expected_outcome,
                    actual_outcome,
                    outcome_rating,
                    lessons_learned,
                ),
            )
            conn.commit()
            return int(cur.lastrowid)

    def update_decision_outcome(
        self, decision_id: int, actual_outcome: str, outcome_rating: int, lessons_learned: str
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE decisions
                SET actual_outcome = ?, outcome_rating = ?, lessons_learned = ?
                WHERE id = ?
                """,
                (actual_outcome, outcome_rating, lessons_learned, decision_id),
            )
            conn.commit()

    def get_decisions_df(self) -> pd.DataFrame:
        with self._connect() as conn:
            return pd.read_sql_query("SELECT * FROM decisions ORDER BY decision_date DESC, id DESC", conn)
