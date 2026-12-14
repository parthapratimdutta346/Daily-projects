# LifeLens – AI-powered Personal Decision Intelligence

**Live App:** https://daily-projects-b8rke5tzfnfck6arscgjvx.streamlit.app/

An end-to-end personal decision intelligence platform built with **Python**, **SQLite**, **scikit-learn**, **XGBoost**, and **Streamlit**.

## Features
- **Activity, Expense, Goal & Decision Logging**: Persistent SQLite store (`lifelens.db`) pre-loaded with a realistic 45-day behavioural dataset.
- **Goal Achievement Prediction**: Trains both **XGBoost (`XGBClassifier`)** and **Random Forest (`RandomForestClassifier`)** on your goal history and recent sleep/focus/distraction habits.
- **Behavioural Pattern Clustering**: Uses **KMeans** to segment days into *Peak Flow Days*, *Balanced Routine*, and *Fatigue & High-Spend Drift*.
- **Time-Series Forecasting**: Uses `Ridge` regression with rolling 7-day momentum and weekday seasonality to forecast the next 14 days of productivity and expenses.
- **Data-Grounded Natural-Language Q&A**: Ask *"Why was my productivity lower this month?"* and receive an explanation backed by your actual period deltas, Pearson correlations, cluster shifts, and decision journal outcomes (with optional LLM narrative enhancement when `OPENAI_API_KEY` or `NVIDIA_API_KEY` is set).

## Run Locally

```bash
pip install -r requirements.txt
streamlit run app.py
```

## Run Tests

```bash
python -m unittest discover -s tests -v
```
