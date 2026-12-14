"""LifeLens — AI-powered Personal Decision Intelligence (Streamlit App)."""

from __future__ import annotations

from datetime import date

import pandas as pd
import streamlit as st

from lifelens.insight_engine import answer_question, compute_period_diagnostics
from lifelens.ml_engine import (
    GoalPredictor,
    cluster_behaviour_patterns,
    forecast_productivity_and_expenses,
)
from lifelens.storage import LifeLensStore

st.set_page_config(
    page_title="LifeLens – AI-powered Personal Decision Intelligence",
    page_icon=":material/psychology:",
    layout="wide",
)


@st.cache_resource
def get_store() -> LifeLensStore:
    store = LifeLensStore()
    store.seed_demo_data()
    return store


store = get_store()

st.title("LifeLens – AI-powered Personal Decision Intelligence")
st.caption(
    "Record daily habits, expenses, goals, and decisions. Analyze behaviour clusters, predict goal success with XGBoost & Random Forest, forecast trends, and ask questions grounded in your actual records."
)

with st.sidebar:
    st.subheader("Workspace Controls")
    if st.button("Reset to 45-Day Demo Dataset", width="stretch"):
        store.seed_demo_data(force=True)
        st.session_state.pop("chat_history", None)
        st.rerun()
    st.info(
        "Runs fully offline using SQLite + scikit-learn + XGBoost. "
        "Set `OPENAI_API_KEY` or `NVIDIA_API_KEY` to enable optional LLM narrative polish."
    )

logs_df = store.get_daily_logs_df()
goals_df = store.get_goals_df()
decisions_df = store.get_decisions_df()

predictor = GoalPredictor()
model_metrics = predictor.fit(logs_df, goals_df)
clustered_df, cluster_summary_df = cluster_behaviour_patterns(logs_df)
forecast_res = forecast_productivity_and_expenses(logs_df, horizon_days=14)
diagnostics = compute_period_diagnostics(logs_df, decisions_df)

# Top KPI row
k1, k2, k3, k4 = st.columns(4)
recent_prod = diagnostics["deltas"]["productivity_score"]["recent"] if diagnostics.get("enough_data") else 0
prod_delta = diagnostics["deltas"]["productivity_score"]["change"] if diagnostics.get("enough_data") else 0
recent_exp = diagnostics["deltas"]["expenses"]["recent"] if diagnostics.get("enough_data") else 0
exp_delta = diagnostics["deltas"]["expenses"]["change"] if diagnostics.get("enough_data") else 0

k1.metric("Recent Avg Productivity", f"{recent_prod:.1f}/100", f"{prod_delta:+.1f} vs baseline")
k2.metric("Recent Daily Spend", f"{recent_exp:.0f}", f"{exp_delta:+.0f} vs baseline", delta_color="inverse")
k3.metric("Logged Days", str(len(logs_df)))
k4.metric("14-Day Productivity Trend", forecast_res.get("productivity_trend", "N/A"))

tab_ask, tab_logs, tab_goals, tab_forecast, tab_journal = st.tabs(
    [
        "Ask LifeLens",
        "Daily Logs & Clusters",
        "Goal Predictor (XGBoost & RF)",
        "Time-Series Forecast",
        "Decision Journal",
    ]
)

# ------------------------------------------------------------------
# Tab 1: Natural-Language Q&A ("Why was my productivity lower this month?")
# ------------------------------------------------------------------
with tab_ask:
    st.subheader("Ask Questions About Your Actual Data")
    quick_cols = st.columns(3)
    quick_prompts = [
        "Why was my productivity lower this month?",
        "Which habits correlate most with my productivity and expenses?",
        "What patterns did my decision journal and clusters reveal?",
    ]

    if "chat_history" not in st.session_state:
        st.session_state["chat_history"] = [
            {
                "role": "assistant",
                "content": answer_question(
                    "Why was my productivity lower this month?",
                    logs_df,
                    goals_df,
                    decisions_df,
                ),
            }
        ]

    selected_quick = None
    for idx, q_text in enumerate(quick_prompts):
        if quick_cols[idx].button(q_text, width="stretch", key=f"quick_q_{idx}"):
            selected_quick = q_text

    user_q = st.chat_input("Ask e.g. 'Why was my productivity lower this month?'")
    active_question = selected_quick or user_q

    if active_question:
        st.session_state["chat_history"].append({"role": "user", "content": active_question})
        reply = answer_question(active_question, logs_df, goals_df, decisions_df)
        st.session_state["chat_history"].append({"role": "assistant", "content": reply})

    for msg in st.session_state["chat_history"]:
        with st.chat_message(msg["role"]):
            st.markdown(msg["content"])

# ------------------------------------------------------------------
# Tab 2: Daily Logs & KMeans Behaviour Clustering
# ------------------------------------------------------------------
with tab_logs:
    left_col, right_col = st.columns([1, 1.3])
    with left_col:
        with st.form("log_activity_form"):
            st.subheader("Record Daily Activity & Expenses")
            log_date = st.date_input("Date", value=date.today())
            sleep_hours = st.slider("Sleep (hours)", 3.0, 10.0, 7.2, 0.25)
            deep_work_hours = st.slider("Deep Work (hours)", 0.0, 10.0, 4.0, 0.25)
            exercise_mins = st.slider("Exercise (minutes)", 0, 120, 35, 5)
            distraction_hours = st.slider("Screen Distraction (hours)", 0.0, 8.0, 2.0, 0.25)
            mood_score = st.slider("Mood (1-10)", 1, 10, 7)
            productivity_score = st.slider("Productivity Score (1-100)", 10, 100, 74)
            expenses = st.number_input("Daily Expenses", min_value=0.0, value=500.0, step=50.0)
            notes = st.text_input("Notes", placeholder="Key context for today")
            if st.form_submit_button("Save Daily Log", type="primary", width="stretch"):
                store.upsert_daily_log(
                    log_date=log_date.isoformat(),
                    sleep_hours=sleep_hours,
                    deep_work_hours=deep_work_hours,
                    exercise_mins=exercise_mins,
                    screen_distraction_hours=distraction_hours,
                    mood_score=mood_score,
                    productivity_score=productivity_score,
                    expenses=expenses,
                    notes=notes,
                )
                st.success(f"Saved log for {log_date.isoformat()}")
                st.rerun()

    with right_col:
        st.subheader("Behavioural Pattern Clusters (KMeans)")
        if not cluster_summary_df.empty:
            st.dataframe(
                cluster_summary_df[
                    [
                        "pattern_name",
                        "days",
                        "productivity_score",
                        "deep_work_hours",
                        "sleep_hours",
                        "screen_distraction_hours",
                        "expenses",
                    ]
                ],
                width="stretch",
                hide_index=True,
            )
            cluster_counts = clustered_df["cluster_name"].value_counts()
            st.bar_chart(cluster_counts)

    st.subheader("Recent Daily Logs")
    st.dataframe(
        clustered_df.sort_values("log_date", ascending=False).head(20),
        width="stretch",
        hide_index=True,
    )

# ------------------------------------------------------------------
# Tab 3: Goal Achievement Prediction (XGBoost & Random Forest)
# ------------------------------------------------------------------
with tab_goals:
    st.subheader("Goal Achievement Predictor (XGBoost + Random Forest)")
    st.caption(
        f"Training fit accuracy — XGBoost: {model_metrics.get('xgb_train_accuracy', 0)}% | "
        f"Random Forest: {model_metrics.get('rf_train_accuracy', 0)}%"
    )

    with st.form("add_goal_form"):
        gc1, gc2, gc3, gc4 = st.columns([2, 1, 1, 1])
        g_title = gc1.text_input("New Goal Title", placeholder="e.g., Build AI SaaS MVP")
        g_cat = gc2.selectbox("Category", ["Career", "Health", "Finance", "Learning"])
        g_hours = gc3.number_input("Hours / Week", 1.0, 40.0, 8.0, 0.5)
        g_diff = gc4.slider("Difficulty (1-5)", 1, 5, 3)
        if st.form_submit_button("Add Active Goal", type="primary"):
            if g_title.strip():
                store.add_goal(g_title.strip(), g_cat, g_hours, streak_days=3, difficulty=g_diff)
                st.success(f"Added goal: {g_title}")
                st.rerun()

    active_goals = goals_df[goals_df["status"] == "active"]
    if active_goals.empty:
        st.info("No active goals yet. Add one above to run XGBoost & Random Forest predictions.")
    else:
        for _, row in active_goals.iterrows():
            pred = predictor.predict_goal(row.to_dict(), logs_df)
            with st.container(border=True):
                c_left, c_right = st.columns([2, 1])
                c_left.markdown(f"**{pred.goal_title}** · `{row['category']}`")
                c_left.write(
                    f"XGBoost: **{pred.xgb_probability}%** | Random Forest: **{pred.rf_probability}%** | Ensemble: **{pred.ensemble_probability}%**"
                )
                c_left.progress(int(pred.ensemble_probability))
                for drv in pred.top_drivers:
                    c_left.caption(f"• {drv}")
                c_right.metric("Prediction", pred.verdict)
                if c_right.button("Mark Achieved", key=f"ach_{row['id']}"):
                    store.update_goal_status(int(row["id"]), "achieved")
                    st.rerun()

# ------------------------------------------------------------------
# Tab 4: Time-Series Forecasting
# ------------------------------------------------------------------
with tab_forecast:
    st.subheader("14-Day Productivity & Expense Forecast")
    forecast_df = forecast_res.get("forecast_df", pd.DataFrame())
    if forecast_df.empty:
        st.warning("Need at least 10 days of logs to generate time-series forecasts.")
    else:
        hist_tail = logs_df.tail(21)[["log_date", "productivity_score", "expenses"]].copy()
        hist_tail["log_date"] = hist_tail["log_date"].dt.strftime("%Y-%m-%d")
        fc_plot = forecast_df.copy()
        fc_plot["log_date"] = fc_plot["log_date"].dt.strftime("%Y-%m-%d")

        prod_chart_df = pd.merge(
            hist_tail[["log_date", "productivity_score"]].rename(columns={"productivity_score": "Actual Productivity"}),
            fc_plot[["log_date", "predicted_productivity"]].rename(columns={"predicted_productivity": "Forecast Productivity"}),
            on="log_date",
            how="outer",
        ).set_index("log_date")

        exp_chart_df = pd.merge(
            hist_tail[["log_date", "expenses"]].rename(columns={"expenses": "Actual Expenses"}),
            fc_plot[["log_date", "predicted_expenses"]].rename(columns={"predicted_expenses": "Forecast Expenses"}),
            on="log_date",
            how="outer",
        ).set_index("log_date")

        fc1, fc2 = st.columns(2)
        fc1.markdown(f"**Productivity Trajectory:** {forecast_res['productivity_trend']} (Avg {forecast_res['avg_forecast_productivity']}/100)")
        fc1.line_chart(prod_chart_df)

        fc2.markdown(f"**Expense Trajectory:** {forecast_res['expense_trend']} (Avg {forecast_res['avg_forecast_expenses']:.0f}/day)")
        fc2.line_chart(exp_chart_df)

        st.dataframe(fc_plot, width="stretch", hide_index=True)

# ------------------------------------------------------------------
# Tab 5: Decision Journal
# ------------------------------------------------------------------
with tab_journal:
    st.subheader("Decision Journal & Outcome Tracker")
    with st.form("add_decision_form"):
        dc1, dc2 = st.columns([2, 1])
        d_title = dc1.text_input("Decision Made", placeholder="e.g., Switched to fixed morning coding block")
        d_cat = dc2.selectbox("Domain", ["Productivity", "Finance", "Health", "Career"])
        d_option = st.text_input("Chosen Option", placeholder="What option did you pick?")
        d_expected = st.text_input("Expected Outcome", placeholder="What did you expect to happen?")
        if st.form_submit_button("Log Decision", type="primary"):
            if d_title.strip() and d_option.strip():
                store.add_decision(date.today().isoformat(), d_cat, d_title.strip(), d_option.strip(), d_expected.strip())
                st.success("Decision logged to journal.")
                st.rerun()

    for _, d_row in decisions_df.iterrows():
        with st.container(border=True):
            rating_label = f"Rated {d_row['outcome_rating']}/5" if int(d_row["outcome_rating"]) > 0 else "Pending Outcome"
            st.markdown(f"**{d_row['title']}** · `{d_row['category']}` · {d_row['decision_date']} · **{rating_label}**")
            st.write(f"**Choice:** {d_row['chosen_option']} | **Expected:** {d_row['expected_outcome']}")
            if d_row["actual_outcome"]:
                st.write(f"**Actual Outcome:** {d_row['actual_outcome']}")
            if d_row["lessons_learned"]:
                st.caption(f"Lesson: {d_row['lessons_learned']}")
            if int(d_row["outcome_rating"]) == 0:
                with st.expander("Record Actual Outcome"):
                    with st.form(f"outcome_form_{d_row['id']}"):
                        actual = st.text_input("What actually happened?", key=f"act_{d_row['id']}")
                        rating = st.slider("Outcome Rating (1=Poor, 5=Great)", 1, 5, 4, key=f"rat_{d_row['id']}")
                        lesson = st.text_input("Lesson Learned", key=f"les_{d_row['id']}")
                        if st.form_submit_button("Save Outcome"):
                            store.update_decision_outcome(int(d_row["id"]), actual, rating, lesson)
                            st.rerun()
