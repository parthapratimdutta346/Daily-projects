"""AI/ML models for LifeLens: XGBoost & Random Forest goal prediction, KMeans clustering, and time-series forecasting."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import Ridge
from sklearn.metrics import accuracy_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from xgboost import XGBClassifier

GOAL_FEATURE_COLUMNS = [
    "weekly_hours_committed",
    "streak_days",
    "difficulty",
    "avg_sleep",
    "avg_deep_work",
    "avg_distraction",
    "avg_mood",
]


@dataclass
class GoalPrediction:
    goal_title: str
    xgb_probability: float
    rf_probability: float
    ensemble_probability: float
    verdict: str
    top_drivers: list[str]


class GoalPredictor:
    """Trains XGBoost and Random Forest models on goal history + habit context."""

    def __init__(self) -> None:
        self.xgb_model = XGBClassifier(
            n_estimators=60,
            max_depth=3,
            learning_rate=0.1,
            eval_metric="logloss",
            random_state=42,
        )
        self.rf_model = Pipeline(
            [
                ("scaler", StandardScaler()),
                ("clf", RandomForestClassifier(n_estimators=100, max_depth=5, random_state=42)),
            ]
        )
        self.is_trained = False
        self.train_metrics: dict[str, float] = {}

    def _build_synthetic_history(self, n_samples: int = 240) -> tuple[pd.DataFrame, np.ndarray]:
        rng = np.random.default_rng(42)
        weekly_hours = rng.uniform(1.0, 16.0, n_samples)
        streak = rng.integers(0, 30, n_samples)
        difficulty = rng.integers(1, 6, n_samples)
        avg_sleep = rng.uniform(5.0, 8.5, n_samples)
        avg_deep_work = rng.uniform(1.0, 6.5, n_samples)
        avg_distraction = rng.uniform(0.5, 5.5, n_samples)
        avg_mood = rng.uniform(3.0, 9.5, n_samples)

        logit = (
            0.26 * weekly_hours
            + 0.14 * streak
            - 0.75 * difficulty
            + 0.55 * avg_sleep
            + 0.45 * avg_deep_work
            - 0.65 * avg_distraction
            + 0.25 * avg_mood
            - 4.2
        )
        probs = 1.0 / (1.0 + np.exp(-logit))
        y = (probs >= 0.5).astype(int)

        df = pd.DataFrame(
            {
                "weekly_hours_committed": weekly_hours,
                "streak_days": streak,
                "difficulty": difficulty,
                "avg_sleep": avg_sleep,
                "avg_deep_work": avg_deep_work,
                "avg_distraction": avg_distraction,
                "avg_mood": avg_mood,
            }
        )
        return df, y

    def fit(self, logs_df: pd.DataFrame, goals_df: pd.DataFrame) -> dict[str, float]:
        X_syn, y_syn = self._build_synthetic_history()

        recent = logs_df.tail(14) if not logs_df.empty else pd.DataFrame()
        avg_sleep = float(recent["sleep_hours"].mean()) if not recent.empty else 7.0
        avg_deep = float(recent["deep_work_hours"].mean()) if not recent.empty else 3.5
        avg_dist = float(recent["screen_distraction_hours"].mean()) if not recent.empty else 2.0
        avg_mood = float(recent["mood_score"].mean()) if not recent.empty else 6.5

        completed = goals_df[goals_df["status"].isin(["achieved", "missed"])] if not goals_df.empty else pd.DataFrame()
        if not completed.empty:
            user_x = pd.DataFrame(
                {
                    "weekly_hours_committed": completed["weekly_hours_committed"].astype(float),
                    "streak_days": completed["streak_days"].astype(float),
                    "difficulty": completed["difficulty"].astype(float),
                    "avg_sleep": avg_sleep,
                    "avg_deep_work": avg_deep,
                    "avg_distraction": avg_dist,
                    "avg_mood": avg_mood,
                }
            )
            user_y = (completed["status"] == "achieved").astype(int).to_numpy()
            # Weight recorded user goals alongside synthetic calibration priors
            X_train = pd.concat([X_syn, pd.concat([user_x] * 4, ignore_index=True)], ignore_index=True)
            y_train = np.concatenate([y_syn, np.tile(user_y, 4)])
        else:
            X_train, y_train = X_syn, y_syn

        self.xgb_model.fit(X_train, y_train)
        self.rf_model.fit(X_train, y_train)
        self.is_trained = True

        self.train_metrics = {
            "xgb_train_accuracy": round(float(accuracy_score(y_train, self.xgb_model.predict(X_train))) * 100, 1),
            "rf_train_accuracy": round(float(accuracy_score(y_train, self.rf_model.predict(X_train))) * 100, 1),
        }
        return self.train_metrics

    def predict_goal(self, goal_row: dict[str, Any], logs_df: pd.DataFrame) -> GoalPrediction:
        if not self.is_trained:
            self.fit(logs_df, pd.DataFrame())

        recent = logs_df.tail(14) if not logs_df.empty else pd.DataFrame()
        avg_sleep = float(recent["sleep_hours"].mean()) if not recent.empty else 7.0
        avg_deep = float(recent["deep_work_hours"].mean()) if not recent.empty else 3.5
        avg_dist = float(recent["screen_distraction_hours"].mean()) if not recent.empty else 2.0
        avg_mood = float(recent["mood_score"].mean()) if not recent.empty else 6.5

        features = pd.DataFrame(
            [
                {
                    "weekly_hours_committed": float(goal_row["weekly_hours_committed"]),
                    "streak_days": float(goal_row["streak_days"]),
                    "difficulty": float(goal_row["difficulty"]),
                    "avg_sleep": avg_sleep,
                    "avg_deep_work": avg_deep,
                    "avg_distraction": avg_dist,
                    "avg_mood": avg_mood,
                }
            ]
        )

        xgb_prob = round(float(self.xgb_model.predict_proba(features)[0][1]) * 100, 1)
        rf_prob = round(float(self.rf_model.predict_proba(features)[0][1]) * 100, 1)
        ensemble_prob = round((xgb_prob + rf_prob) / 2.0, 1)

        verdict = "Likely to Achieve" if ensemble_prob >= 65 else ("Moderate Risk" if ensemble_prob >= 45 else "At Risk")

        drivers = []
        if float(goal_row["weekly_hours_committed"]) >= 8:
            drivers.append(f"Strong weekly commitment ({goal_row['weekly_hours_committed']}h/wk)")
        else:
            drivers.append(f"Low weekly hours ({goal_row['weekly_hours_committed']}h/wk) slows momentum")
        if int(goal_row["streak_days"]) >= 10:
            drivers.append(f"Consistent {goal_row['streak_days']}-day streak")
        else:
            drivers.append(f"Short streak ({goal_row['streak_days']} days); aim for 10+ days")
        if avg_dist > 2.8:
            drivers.append(f"Recent screen distraction ({avg_dist:.1f}h/day) is dragging focus")
        if avg_sleep < 6.8:
            drivers.append(f"Recent sleep average ({avg_sleep:.1f}h) lowers execution capacity")

        return GoalPrediction(
            goal_title=str(goal_row["title"]),
            xgb_probability=xgb_prob,
            rf_probability=rf_prob,
            ensemble_probability=ensemble_prob,
            verdict=verdict,
            top_drivers=drivers,
        )


def cluster_behaviour_patterns(logs_df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Identify behavioural clusters across daily habits, productivity, and expenses."""
    if len(logs_df) < 6:
        out = logs_df.copy()
        out["cluster_name"] = "Insufficient Data"
        return out, pd.DataFrame()

    cols = [
        "sleep_hours",
        "deep_work_hours",
        "exercise_mins",
        "screen_distraction_hours",
        "expenses",
        "productivity_score",
    ]
    scaled = StandardScaler().fit_transform(logs_df[cols])
    n_clusters = min(3, len(logs_df))
    kmeans = KMeans(n_clusters=n_clusters, n_init=10, random_state=42)
    labels = kmeans.fit_predict(scaled)

    clustered = logs_df.copy()
    clustered["cluster_id"] = labels

    summary = (
        clustered.groupby("cluster_id")[cols]
        .mean()
        .round(2)
        .assign(days=clustered.groupby("cluster_id").size())
        .sort_values("productivity_score", ascending=False)
    )

    label_names = ["Peak Flow Days", "Balanced Routine", "Fatigue & High-Spend Drift"]
    id_to_name = {cid: label_names[min(idx, len(label_names) - 1)] for idx, cid in enumerate(summary.index)}
    clustered["cluster_name"] = clustered["cluster_id"].map(id_to_name)
    summary["pattern_name"] = [id_to_name[cid] for cid in summary.index]
    summary = summary.reset_index(drop=True)
    return clustered, summary


def forecast_productivity_and_expenses(logs_df: pd.DataFrame, horizon_days: int = 14) -> dict[str, Any]:
    """Time-series forecasting for productivity and expenses using trend + rolling lag + weekday features."""
    if len(logs_df) < 10:
        return {"forecast_df": pd.DataFrame(), "productivity_trend": "Insufficient data", "expense_trend": "Insufficient data"}

    df = logs_df.sort_values("log_date").reset_index(drop=True).copy()
    df["t"] = np.arange(len(df), dtype=float)
    df["is_weekend"] = (df["log_date"].dt.weekday >= 5).astype(float)
    df["prod_ma7"] = df["productivity_score"].rolling(7, min_periods=1).mean().shift(1).fillna(df["productivity_score"].iloc[0])
    df["exp_ma7"] = df["expenses"].rolling(7, min_periods=1).mean().shift(1).fillna(df["expenses"].iloc[0])

    prod_model = Ridge(alpha=2.0)
    prod_model.fit(df[["t", "is_weekend", "prod_ma7"]], df["productivity_score"])

    exp_model = Ridge(alpha=2.0)
    exp_model.fit(df[["t", "is_weekend", "exp_ma7"]], df["expenses"])

    last_date = df["log_date"].iloc[-1]
    recent_prods = list(df["productivity_score"].tail(7).astype(float))
    recent_exps = list(df["expenses"].tail(7).astype(float))

    future_rows = []
    for step in range(1, horizon_days + 1):
        next_date = last_date + pd.Timedelta(days=step)
        t_val = float(len(df) - 1 + step)
        weekend = 1.0 if next_date.weekday() >= 5 else 0.0
        p_ma = float(np.mean(recent_prods[-7:]))
        e_ma = float(np.mean(recent_exps[-7:]))

        pred_prod = float(np.clip(prod_model.predict(pd.DataFrame([{"t": t_val, "is_weekend": weekend, "prod_ma7": p_ma}]))[0], 10, 100))
        pred_exp = float(np.clip(exp_model.predict(pd.DataFrame([{"t": t_val, "is_weekend": weekend, "exp_ma7": e_ma}]))[0], 50, 10000))

        recent_prods.append(pred_prod)
        recent_exps.append(pred_exp)
        future_rows.append(
            {
                "log_date": next_date,
                "predicted_productivity": round(pred_prod, 1),
                "predicted_expenses": round(pred_exp, 2),
            }
        )

    forecast_df = pd.DataFrame(future_rows)
    prod_delta = forecast_df["predicted_productivity"].iloc[-1] - float(df["productivity_score"].tail(7).mean())
    exp_delta = forecast_df["predicted_expenses"].iloc[-1] - float(df["expenses"].tail(7).mean())

    return {
        "forecast_df": forecast_df,
        "productivity_trend": "Improving" if prod_delta > 2 else ("Declining" if prod_delta < -2 else "Stable"),
        "expense_trend": "Rising" if exp_delta > 40 else ("Falling" if exp_delta < -40 else "Stable"),
        "avg_forecast_productivity": round(float(forecast_df["predicted_productivity"].mean()), 1),
        "avg_forecast_expenses": round(float(forecast_df["predicted_expenses"].mean()), 2),
    }
