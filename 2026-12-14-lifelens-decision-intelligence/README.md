# LifeLens – AI-powered Personal Decision Intelligence

**Live Full-Stack App (React + Python + PostgreSQL on Render):** https://lifelens-ai-q07m.onrender.com/  
**Live Streamlit App:** https://daily-projects-b8rke5tzfnfck6arscgjvx.streamlit.app/

An end-to-end personal decision intelligence platform with a **React + Vite** dashboard (`frontend/`), a **Python REST API + PostgreSQL** backend (`backend/` + `lifelens/`), and an alternative **Streamlit** UI (`app.py`).

## Architecture
- **Frontend (`frontend/`)**: React 18 + Vite glassmorphic telemetry UI with custom SVG time-series forecast charts, KMeans cluster breakdown, live XGBoost vs. Random Forest "What-If" goal simulator, Decision Journal, and *Ask LifeLens* Q&A.
- **Backend (`backend/` & `lifelens/`)**:
  - `backend/schema.sql` & `lifelens/storage.py`: **PostgreSQL** (`psycopg`) persistence with automatic SQLite local fallback (`lifelens.db`), seeded with 45 days of realistic activity/expense logs, goals, and decisions.
  - `lifelens/ml_engine.py`: **XGBoost (`XGBClassifier`)** & **Random Forest (`RandomForestClassifier`)** goal prediction, **KMeans** behavioural clustering, and **Ridge** 14-day time-series forecasting.
  - `lifelens/insight_engine.py`: Data-grounded Q&A answering *"Why was my productivity lower this month?"* using actual period deltas, Pearson correlations, cluster shifts, and decision outcomes (with optional OpenAI/NVIDIA LLM narrative polish).
  - `backend/server.py`: Python REST API (`GET /api/health`, `GET /api/dashboard`, `POST /api/logs`, `POST /api/goals`, `POST /api/goals/simulate`, `POST /api/decisions`, `POST /api/ask`) that also serves the built React app (`frontend/dist`).

## Run Full Stack (React + Python + PostgreSQL)

### Option 1: Docker Compose (PostgreSQL 16 + Python API + Built React UI)
```bash
cd frontend && npm install && npm run build && cd ..
docker compose up --build
```
Then open `http://localhost:8000`.

### Option 2: Local Python + React Dev Server
```bash
pip install -r requirements.txt
# Optional for PostgreSQL: set DATABASE_URL=postgresql://lifelens:lifelens_dev_password@localhost:5432/lifelens
python -m backend.server
```
In a second terminal:
```bash
cd frontend
npm install
npm run dev
```

## Run Tests

```bash
python -m unittest discover -s tests -v
```
