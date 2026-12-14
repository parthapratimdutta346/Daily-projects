"""Natural-language insight engine that explains questions using recorded LifeLens data (with optional LLM polish)."""

from __future__ import annotations

import os
from typing import Any

import pandas as pd

from lifelens.ml_engine import cluster_behaviour_patterns


def compute_period_diagnostics(logs_df: pd.DataFrame, decisions_df: pd.DataFrame) -> dict[str, Any]:
    """Compare recent period vs prior baseline and compute correlations."""
    if len(logs_df) < 6:
        return {"enough_data": False}

    ordered = logs_df.sort_values("log_date").reset_index(drop=True)
    split_idx = max(3, len(ordered) // 2)
    recent = ordered.tail(min(15, len(ordered) - split_idx if len(ordered) > 20 else len(ordered) // 2))
    prior = ordered.iloc[: len(ordered) - len(recent)]

    metrics = [
        "productivity_score",
        "sleep_hours",
        "deep_work_hours",
        "exercise_mins",
        "screen_distraction_hours",
        "mood_score",
        "expenses",
    ]
    deltas = {}
    for col in metrics:
        rec_val = float(recent[col].mean())
        pri_val = float(prior[col].mean())
        deltas[col] = {
            "recent": round(rec_val, 2),
            "prior": round(pri_val, 2),
            "change": round(rec_val - pri_val, 2),
        }

    corr_cols = ["sleep_hours", "deep_work_hours", "exercise_mins", "screen_distraction_hours", "mood_score", "expenses"]
    correlations = {}
    for col in corr_cols:
        corr = ordered["productivity_score"].corr(ordered[col])
        correlations[col] = round(float(corr), 2) if pd.notna(corr) else 0.0

    clustered, _ = cluster_behaviour_patterns(ordered)
    recent_clusters = clustered.tail(len(recent))["cluster_name"].value_counts().to_dict()
    prior_clusters = clustered.iloc[: len(ordered) - len(recent)]["cluster_name"].value_counts().to_dict()

    low_decisions = []
    if not decisions_df.empty:
        rated = decisions_df[decisions_df["outcome_rating"].isin([1, 2])]
        for _, row in rated.head(3).iterrows():
            low_decisions.append(f"{row['title']} (rating {row['outcome_rating']}/5): {row['actual_outcome']}")

    return {
        "enough_data": True,
        "recent_days": len(recent),
        "prior_days": len(prior),
        "deltas": deltas,
        "correlations": correlations,
        "recent_clusters": recent_clusters,
        "prior_clusters": prior_clusters,
        "low_decisions": low_decisions,
    }


def _try_llm_synthesis(question: str, context_summary: str) -> str | None:
    """Optionally enhance explanation using an available OpenAI/NVIDIA/Gemini key."""
    api_key = os.getenv("OPENAI_API_KEY") or os.getenv("NVIDIA_API_KEY")
    if not api_key:
        return None
    try:
        from openai import OpenAI  # type: ignore

        base_url = "https://integrate.api.nvidia.com/v1" if os.getenv("NVIDIA_API_KEY") and not os.getenv("OPENAI_API_KEY") else None
        model = "meta/llama-3.1-70b-instruct" if base_url else "gpt-4o-mini"
        client = OpenAI(api_key=api_key, base_url=base_url) if base_url else OpenAI(api_key=api_key)
        resp = client.chat.completions.create(
            model=model,
            messages=[
                {
                    "role": "system",
                    "content": "You are LifeLens Personal Decision Intelligence. Answer strictly using the provided metrics and decision records.",
                },
                {"role": "user", "content": f"Question: {question}\n\nRecorded Data Summary:\n{context_summary}"},
            ],
            temperature=0.3,
            max_tokens=450,
        )
        text = resp.choices[0].message.content
        return text.strip() if text else None
    except Exception:
        return None


def answer_question(
    question: str,
    logs_df: pd.DataFrame,
    goals_df: pd.DataFrame,
    decisions_df: pd.DataFrame,
    use_llm: bool = True,
) -> str:
    """Answer natural-language user questions strictly from actual recorded SQLite data."""
    diag = compute_period_diagnostics(logs_df, decisions_df)
    if not diag["enough_data"]:
        return "Not enough daily logs yet (need at least 6 days of records to detect behavioural patterns and trends)."

    d = diag["deltas"]
    c = diag["correlations"]
    prod_change = d["productivity_score"]["change"]
    prod_dir = "lower" if prod_change < 0 else "higher"

    lines = [
        f"### Data-Backed Analysis ({diag['recent_days']} recent days vs. {diag['prior_days']} prior days)",
        f"- **Productivity:** {d['productivity_score']['recent']}/100 vs. {diag['prior_days']}-day baseline {d['productivity_score']['prior']}/100 ({prod_change:+.1f} pts — **{prod_dir}**).",
        "",
        "#### Key Drivers Observed in Your Logs",
        f"- **Deep Work:** {d['deep_work_hours']['recent']}h/day vs. {d['deep_work_hours']['prior']}h/day ({d['deep_work_hours']['change']:+.2f}h, correlation with productivity `r = {c['deep_work_hours']}`)",
        f"- **Sleep:** {d['sleep_hours']['recent']}h/night vs. {d['sleep_hours']['prior']}h/night ({d['sleep_hours']['change']:+.2f}h, `r = {c['sleep_hours']}`)",
        f"- **Screen Distraction:** {d['screen_distraction_hours']['recent']}h/day vs. {d['screen_distraction_hours']['prior']}h/day ({d['screen_distraction_hours']['change']:+.2f}h, `r = {c['screen_distraction_hours']}`)",
        f"- **Exercise:** {d['exercise_mins']['recent']} min/day vs. {d['exercise_mins']['prior']} min/day ({d['exercise_mins']['change']:+.1f} min)",
        f"- **Daily Expenses:** {d['expenses']['recent']} vs. {d['expenses']['prior']} ({d['expenses']['change']:+.2f} per day)",
    ]

    if diag["recent_clusters"]:
        cluster_str = ", ".join(f"{name}: {cnt}d" for name, cnt in diag["recent_clusters"].items())
        lines.append(f"- **Behaviour Clusters (Recent):** {cluster_str}")

    if diag["low_decisions"]:
        lines.append("")
        lines.append("#### Decision Journal Factors")
        for item in diag["low_decisions"]:
            lines.append(f"- {item}")

    if not goals_df.empty:
        active_cnt = int((goals_df["status"] == "active").sum())
        achieved_cnt = int((goals_df["status"] == "achieved").sum())
        missed_cnt = int((goals_df["status"] == "missed").sum())
        lines.append("")
        lines.append(f"#### Goal Context: {achieved_cnt} achieved, {missed_cnt} missed, {active_cnt} active")

    lines.append("")
    lines.append("#### Recommended Actions")
    if d["sleep_hours"]["change"] < -0.4:
        lines.append(f"- Restore sleep toward **{d['sleep_hours']['prior']}h/night** (currently down {abs(d['sleep_hours']['change']):.1f}h).")
    if d["screen_distraction_hours"]["change"] > 0.5:
        lines.append(f"- Cap screen distraction below **2.0h/day** (currently {d['screen_distraction_hours']['recent']}h/day).")
    if d["deep_work_hours"]["change"] < -0.5:
        lines.append("- Reclaim a protected morning 90-minute deep-work block before checking messages.")
    if d["expenses"]["change"] > 100:
        lines.append("- Review evening impulse spending triggers logged alongside high-distraction days.")

    structured_report = "\n".join(lines)

    if use_llm:
        llm_answer = _try_llm_synthesis(question, structured_report)
        if llm_answer:
            return f"{llm_answer}\n\n---\n{structured_report}"

    return structured_report
