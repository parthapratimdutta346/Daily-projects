-- LifeLens PostgreSQL Schema

CREATE TABLE IF NOT EXISTS daily_logs (
    log_date DATE PRIMARY KEY,
    sleep_hours DOUBLE PRECISION NOT NULL,
    deep_work_hours DOUBLE PRECISION NOT NULL,
    exercise_mins INTEGER NOT NULL,
    screen_distraction_hours DOUBLE PRECISION NOT NULL,
    mood_score INTEGER NOT NULL,
    productivity_score INTEGER NOT NULL,
    expenses DOUBLE PRECISION NOT NULL,
    notes TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS goals (
    id SERIAL PRIMARY KEY,
    title VARCHAR(200) NOT NULL,
    category VARCHAR(64) NOT NULL,
    weekly_hours_committed DOUBLE PRECISION NOT NULL,
    streak_days INTEGER NOT NULL DEFAULT 0,
    difficulty INTEGER NOT NULL DEFAULT 3,
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    created_at DATE NOT NULL DEFAULT CURRENT_DATE
);

CREATE TABLE IF NOT EXISTS decisions (
    id SERIAL PRIMARY KEY,
    decision_date DATE NOT NULL,
    category VARCHAR(64) NOT NULL,
    title VARCHAR(200) NOT NULL,
    chosen_option TEXT NOT NULL,
    expected_outcome TEXT NOT NULL,
    actual_outcome TEXT DEFAULT '',
    outcome_rating INTEGER NOT NULL DEFAULT 0,
    lessons_learned TEXT DEFAULT ''
);
