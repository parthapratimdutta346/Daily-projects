import React, { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Brain,
  Database,
  Layers,
  RefreshCw,
  Send,
  Sparkles,
  Target,
  TrendingUp
} from 'lucide-react';
import ForecastChart from './components/ForecastChart.jsx';

const API_BASE = import.meta.env.VITE_API_URL || '';

const QUICK_QUESTIONS = [
  'Why was my productivity lower this month?',
  'How do my sleep, screen distraction, and expenses affect productivity?',
  'What do my decision journal outcomes and behaviour clusters show?'
];

const NAV_ITEMS = [
  { id: 'overview', label: 'Ask LifeLens', icon: Brain },
  { id: 'habits', label: 'Daily Logs & Clusters', icon: Layers },
  { id: 'goals', label: 'Goal Predictor (XGB/RF)', icon: Target },
  { id: 'forecast', label: 'Time-Series Forecast', icon: TrendingUp },
  { id: 'journal', label: 'Decision Journal', icon: BookOpen }
];

function renderFormattedText(text) {
  const lines = String(text || '').split('\n');
  const formatInline = (line) =>
    line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={i} style={{ color: '#f8fafc' }}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return (
          <code key={i} className="mono" style={{ background: 'rgba(148,163,184,0.16)', padding: '1px 5px', borderRadius: 4, fontSize: '0.84em', color: '#38bdf8' }}>
            {part.slice(1, -1)}
          </code>
        );
      }
      return part;
    });

  return lines.map((raw, idx) => {
    const line = raw.trim();
    if (!line) return <div key={idx} style={{ height: 6 }} />;
    if (line === '---') return <hr key={idx} style={{ borderColor: 'rgba(148,163,184,0.15)', margin: '8px 0' }} />;
    if (line.startsWith('#### ')) {
      return <h4 key={idx} style={{ color: '#34d399', fontSize: '0.92rem', marginTop: 8, marginBottom: 3 }}>{line.slice(5)}</h4>;
    }
    if (line.startsWith('### ')) {
      return <h3 key={idx} style={{ color: '#f8fafc', fontSize: '1rem', marginBottom: 4 }}>{line.slice(4)}</h3>;
    }
    if (line.startsWith('- ')) {
      return (
        <div key={idx} style={{ paddingLeft: 12, position: 'relative', marginBottom: 3, color: '#cbd5e1' }}>
          <span style={{ position: 'absolute', left: 0, color: '#34d399' }}>•</span>
          {formatInline(line.slice(2))}
        </div>
      );
    }
    return <p key={idx} style={{ marginBottom: 4, color: '#cbd5e1' }}>{formatInline(line)}</p>;
  });
}

export default function App() {
  const [activeTab, setActiveTab] = useState('overview');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [chatHistory, setChatHistory] = useState([]);
  const [questionInput, setQuestionInput] = useState('');
  const [asking, setAsking] = useState(false);

  const [logForm, setLogForm] = useState({
    log_date: new Date().toISOString().slice(0, 10),
    sleep_hours: 7.2,
    deep_work_hours: 4.2,
    exercise_mins: 35,
    screen_distraction_hours: 1.9,
    mood_score: 7,
    productivity_score: 76,
    expenses: 520,
    notes: ''
  });

  const [goalForm, setGoalForm] = useState({
    title: '',
    category: 'Career',
    weekly_hours_committed: 8,
    streak_days: 4,
    difficulty: 3
  });

  const [simForm, setSimForm] = useState({
    title: 'What-If Target Goal',
    weekly_hours_committed: 10,
    streak_days: 12,
    difficulty: 3
  });
  const [simResult, setSimResult] = useState(null);

  const [decisionForm, setDecisionForm] = useState({
    decision_date: new Date().toISOString().slice(0, 10),
    category: 'Productivity',
    title: '',
    chosen_option: '',
    expected_outcome: ''
  });

  const [outcomeDrafts, setOutcomeDrafts] = useState({});

  async function fetchDashboard() {
    setLoading(true);
    setError('');
    try {
      const resp = await fetch(`${API_BASE}/api/dashboard`);
      if (!resp.ok) throw new Error(`API returned ${resp.status}`);
      const payload = await resp.json();
      setData(payload);
      setChatHistory((prev) =>
        prev.length
          ? prev
          : [
              {
                role: 'assistant',
                content: payload.default_insight
              }
            ]
      );
    } catch (err) {
      setError(`Could not reach Python backend (${err.message}). Start it with: python -m backend.server`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchDashboard();
  }, []);

  useEffect(() => {
    if (!data) return;
    fetch(`${API_BASE}/api/goals/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(simForm)
    })
      .then((r) => r.json())
      .then((res) => setSimResult(res.prediction))
      .catch(() => {});
  }, [simForm, data]);

  async function handleAsk(q) {
    const prompt = (q || questionInput).trim();
    if (!prompt || asking) return;
    setAsking(true);
    setQuestionInput('');
    setChatHistory((prev) => [...prev, { role: 'user', content: prompt }]);
    try {
      const resp = await fetch(`${API_BASE}/api/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: prompt })
      });
      const res = await resp.json();
      setChatHistory((prev) => [...prev, { role: 'assistant', content: res.answer || res.error }]);
    } catch (err) {
      setChatHistory((prev) => [...prev, { role: 'assistant', content: `Error: ${err.message}` }]);
    } finally {
      setAsking(false);
    }
  }

  async function postAndRefresh(path, body) {
    const resp = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const payload = await resp.json();
    if (resp.ok) setData(payload);
  }

  const diag = data?.diagnostics;
  const prodDelta = diag?.deltas?.productivity_score?.change ?? 0;
  const expDelta = diag?.deltas?.expenses?.change ?? 0;

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div>
          <div className="brand">
            <div className="brand-icon">
              <Brain size={22} />
            </div>
            <div>
              <h1>LifeLens</h1>
              <span>Decision Intelligence</span>
            </div>
          </div>

          <nav className="nav-list">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  className={`nav-btn ${activeTab === item.id ? 'active' : ''}`}
                  onClick={() => setActiveTab(item.id)}
                >
                  <Icon size={18} />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="status-chip">
            <span className={`dot ${error ? 'warn' : ''}`} />
            <div>
              <strong style={{ color: '#f1f5f9', display: 'block' }}>
                {data ? `DB: ${data.database.toUpperCase()}` : 'Connecting...'}
              </strong>
              <span>XGBoost · RF · KMeans · Ridge</span>
            </div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => postAndRefresh('/api/seed', {})}>
            <RefreshCw size={14} /> Reset 45-Day Demo Data
          </button>
        </div>
      </aside>

      <main className="main-stage">
        <header className="hero-header">
          <div>
            <h2>LifeLens – AI-powered Personal Decision Intelligence</h2>
            <p>Behavioural clustering, XGBoost goal prediction, time-series forecasting, and data-grounded insights.</p>
          </div>
          {data && (
            <span className="pill">
              <Sparkles size={13} style={{ marginRight: 5, verticalAlign: 'middle' }} />
              XGB {data.model_metrics.xgb_train_accuracy}% · RF {data.model_metrics.rf_train_accuracy}%
            </span>
          )}
        </header>

        {error && (
          <div className="card" style={{ borderColor: 'rgba(251,113,133,0.45)' }}>
            <strong>Backend Connection Needed</strong>
            <p style={{ color: '#94a3b8', marginTop: 6 }}>{error}</p>
          </div>
        )}

        {loading && !data ? (
          <div className="card">Loading LifeLens telemetry...</div>
        ) : (
          data && (
            <>
              <section className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-top">
                    <span>Recent Productivity</span>
                    <Activity size={16} color="#34d399" />
                  </div>
                  <div className="kpi-value mono">{diag?.deltas?.productivity_score?.recent ?? 0}/100</div>
                  <div className={`kpi-delta ${prodDelta >= 0 ? 'delta-good' : 'delta-bad'}`}>
                    {prodDelta >= 0 ? '+' : ''}
                    {prodDelta} pts vs baseline
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-top">
                    <span>Recent Daily Spend</span>
                    <Database size={16} color="#38bdf8" />
                  </div>
                  <div className="kpi-value mono">{Math.round(diag?.deltas?.expenses?.recent ?? 0)}</div>
                  <div className={`kpi-delta ${expDelta <= 0 ? 'delta-good' : 'delta-bad'}`}>
                    {expDelta >= 0 ? '+' : ''}
                    {Math.round(expDelta)} / day vs baseline
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-top">
                    <span>14-Day Prod Forecast</span>
                    <TrendingUp size={16} color="#a78bfa" />
                  </div>
                  <div className="kpi-value">{data.forecast.productivity_trend}</div>
                  <div className="kpi-delta delta-info">Avg {data.forecast.avg_forecast_productivity}/100 projected</div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-top">
                    <span>Active Goals</span>
                    <Target size={16} color="#fbbf24" />
                  </div>
                  <div className="kpi-value mono">{data.goals.filter((g) => g.status === 'active').length}</div>
                  <div className="kpi-delta delta-good">{data.logs.length} days tracked</div>
                </div>
              </section>

              {activeTab === 'overview' && (
                <div className="grid-2">
                  <div className="card">
                    <div className="card-title">
                      <h3>
                        <Brain size={18} color="#34d399" /> Ask LifeLens
                      </h3>
                      <span className="pill">Grounded in {data.logs.length} Days</span>
                    </div>

                    <div className="quick-prompts">
                      {QUICK_QUESTIONS.map((q) => (
                        <button key={q} className="prompt-chip" onClick={() => handleAsk(q)}>
                          {q}
                        </button>
                      ))}
                    </div>

                    <div className="chat-box">
                      {chatHistory.map((m, idx) => (
                        <div key={idx} className={`chat-msg ${m.role}`} style={{ whiteSpace: m.role === 'user' ? 'pre-wrap' : 'normal' }}>
                          {m.role === 'user' ? m.content : renderFormattedText(m.content)}
                        </div>
                      ))}
                    </div>

                    <form
                      className="input-row"
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleAsk();
                      }}
                    >
                      <input
                        value={questionInput}
                        onChange={(e) => setQuestionInput(e.target.value)}
                        placeholder="Ask e.g. Why was my productivity lower this month?"
                      />
                      <button className="btn" type="submit" disabled={asking}>
                        <Send size={15} /> {asking ? 'Analyzing...' : 'Ask'}
                      </button>
                    </form>
                  </div>

                  <div>
                    <div className="card">
                      <div className="card-title">
                        <h3>Productivity Correlations (Pearson r)</h3>
                      </div>
                      {Object.entries(diag?.correlations || {}).map(([key, val]) => {
                        const pct = Math.min(100, Math.round(Math.abs(val) * 100));
                        const positive = val >= 0;
                        return (
                          <div key={key} className="corr-row">
                            <span className="corr-label">{key.replace(/_/g, ' ')}</span>
                            <div className="corr-track">
                              <div
                                style={{
                                  width: `${pct}%`,
                                  height: '100%',
                                  background: positive ? '#34d399' : '#fb7185'
                                }}
                              />
                            </div>
                            <span className="mono" style={{ width: 48, textAlign: 'right', color: positive ? '#34d399' : '#fb7185' }}>
                              {val > 0 ? `+${val}` : val}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    <div className="card">
                      <div className="card-title">
                        <h3>Recent Shift Summary</h3>
                      </div>
                      <p style={{ fontSize: '0.88rem', color: '#cbd5e1', lineHeight: 1.6 }}>
                        Recent {diag.recent_days} days vs. prior {diag.prior_days} days: Sleep changed by{' '}
                        <strong className="mono">{diag.deltas.sleep_hours.change}h</strong>, Deep Work by{' '}
                        <strong className="mono">{diag.deltas.deep_work_hours.change}h</strong>, and Screen Distraction by{' '}
                        <strong className="mono">
                          {diag.deltas.screen_distraction_hours.change >= 0 ? '+' : ''}
                          {diag.deltas.screen_distraction_hours.change}h
                        </strong>
                        .
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'habits' && (
                <div className="grid-2">
                  <div className="card">
                    <div className="card-title">
                      <h3>Log Daily Habits &amp; Expenses</h3>
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        postAndRefresh('/api/logs', logForm);
                      }}
                    >
                      <div className="form-grid">
                        <div className="form-group">
                          <label>Date</label>
                          <input type="date" value={logForm.log_date} onChange={(e) => setLogForm({ ...logForm, log_date: e.target.value })} />
                        </div>
                        <div className="form-group">
                          <label>Sleep (hrs)</label>
                          <input type="number" step="0.25" value={logForm.sleep_hours} onChange={(e) => setLogForm({ ...logForm, sleep_hours: e.target.value })} />
                        </div>
                        <div className="form-group">
                          <label>Deep Work (hrs)</label>
                          <input type="number" step="0.25" value={logForm.deep_work_hours} onChange={(e) => setLogForm({ ...logForm, deep_work_hours: e.target.value })} />
                        </div>
                        <div className="form-group">
                          <label>Exercise (mins)</label>
                          <input type="number" value={logForm.exercise_mins} onChange={(e) => setLogForm({ ...logForm, exercise_mins: e.target.value })} />
                        </div>
                        <div className="form-group">
                          <label>Screen Distraction (hrs)</label>
                          <input type="number" step="0.25" value={logForm.screen_distraction_hours} onChange={(e) => setLogForm({ ...logForm, screen_distraction_hours: e.target.value })} />
                        </div>
                        <div className="form-group">
                          <label>Productivity (1-100)</label>
                          <input type="number" min="1" max="100" value={logForm.productivity_score} onChange={(e) => setLogForm({ ...logForm, productivity_score: e.target.value })} />
                        </div>
                        <div className="form-group">
                          <label>Mood (1-10)</label>
                          <input type="number" min="1" max="10" value={logForm.mood_score} onChange={(e) => setLogForm({ ...logForm, mood_score: e.target.value })} />
                        </div>
                        <div className="form-group">
                          <label>Daily Expenses</label>
                          <input type="number" value={logForm.expenses} onChange={(e) => setLogForm({ ...logForm, expenses: e.target.value })} />
                        </div>
                      </div>
                      <div className="form-group" style={{ marginTop: 12 }}>
                        <label>Notes</label>
                        <input value={logForm.notes} onChange={(e) => setLogForm({ ...logForm, notes: e.target.value })} placeholder="Optional context for today" />
                      </div>
                      <button className="btn" type="submit" style={{ width: '100%', marginTop: 8 }}>
                        Save Activity Log &amp; Re-Cluster
                      </button>
                    </form>
                  </div>

                  <div className="card">
                    <div className="card-title">
                      <h3>KMeans Behaviour Clusters</h3>
                      <span className="pill">3 Clusters</span>
                    </div>
                    {data.clusters.map((c) => (
                      <div key={c.pattern_name} className="cluster-card">
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                          <strong>{c.pattern_name}</strong>
                          <span className="mono pill">{c.days} days</span>
                        </div>
                        <div style={{ fontSize: '0.82rem', color: '#94a3b8' }}>
                          Avg Prod: <strong style={{ color: '#f1f5f9' }}>{c.productivity_score}</strong> · Deep Work:{' '}
                          <strong style={{ color: '#f1f5f9' }}>{c.deep_work_hours}h</strong> · Sleep:{' '}
                          <strong style={{ color: '#f1f5f9' }}>{c.sleep_hours}h</strong> · Spend:{' '}
                          <strong style={{ color: '#f1f5f9' }}>{c.expenses}</strong>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeTab === 'goals' && (
                <div className="grid-2">
                  <div>
                    <div className="card">
                      <div className="card-title">
                        <h3>Active Goals — XGBoost &amp; Random Forest</h3>
                      </div>
                      {data.goals
                        .filter((g) => g.status === 'active')
                        .map((g) => {
                          const p = g.prediction;
                          return (
                            <div key={g.id} className="cluster-card">
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <strong>{g.title}</strong>
                                <span className={`pill ${p.ensemble_probability >= 65 ? '' : p.ensemble_probability >= 45 ? 'warn' : 'danger'}`}>
                                  {p.verdict} ({p.ensemble_probability}%)
                                </span>
                              </div>
                              <div style={{ fontSize: '0.82rem', color: '#94a3b8', marginTop: 6 }}>
                                XGBoost: <strong className="mono">{p.xgb_probability}%</strong> · Random Forest:{' '}
                                <strong className="mono">{p.rf_probability}%</strong>
                              </div>
                              <div className="progress-bar">
                                <div className="progress-fill" style={{ width: `${p.ensemble_probability}%` }} />
                              </div>
                              <ul style={{ paddingLeft: 18, fontSize: '0.8rem', color: '#cbd5e1', marginBottom: 10 }}>
                                {p.top_drivers.map((d, idx) => (
                                  <li key={idx}>{d}</li>
                                ))}
                              </ul>
                              <button className="btn btn-ghost btn-sm" onClick={() => postAndRefresh(`/api/goals/${g.id}/status`, { status: 'achieved' })}>
                                Mark Achieved
                              </button>
                            </div>
                          );
                        })}
                    </div>

                    <div className="card">
                      <div className="card-title">
                        <h3>Add New Goal</h3>
                      </div>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!goalForm.title.trim()) return;
                          postAndRefresh('/api/goals', goalForm);
                          setGoalForm({ ...goalForm, title: '' });
                        }}
                      >
                        <div className="form-grid">
                          <div className="form-group">
                            <label>Goal Title</label>
                            <input value={goalForm.title} onChange={(e) => setGoalForm({ ...goalForm, title: e.target.value })} placeholder="e.g., Ship Full-Stack AI App" />
                          </div>
                          <div className="form-group">
                            <label>Category</label>
                            <select value={goalForm.category} onChange={(e) => setGoalForm({ ...goalForm, category: e.target.value })}>
                              <option>Career</option>
                              <option>Health</option>
                              <option>Finance</option>
                              <option>Learning</option>
                            </select>
                          </div>
                          <div className="form-group">
                            <label>Weekly Hours</label>
                            <input type="number" value={goalForm.weekly_hours_committed} onChange={(e) => setGoalForm({ ...goalForm, weekly_hours_committed: e.target.value })} />
                          </div>
                          <div className="form-group">
                            <label>Difficulty (1-5)</label>
                            <input type="number" min="1" max="5" value={goalForm.difficulty} onChange={(e) => setGoalForm({ ...goalForm, difficulty: e.target.value })} />
                          </div>
                        </div>
                        <button className="btn" type="submit" style={{ marginTop: 12, width: '100%' }}>
                          Predict &amp; Save Goal
                        </button>
                      </form>
                    </div>
                  </div>

                  <div className="card">
                    <div className="card-title">
                      <h3>What-If ML Simulator</h3>
                      <span className="pill">Live Inference</span>
                    </div>
                    <div className="form-group" style={{ marginBottom: 12 }}>
                      <label>Weekly Hours Committed: {simForm.weekly_hours_committed}h</label>
                      <input type="range" min="1" max="20" value={simForm.weekly_hours_committed} onChange={(e) => setSimForm({ ...simForm, weekly_hours_committed: Number(e.target.value) })} />
                    </div>
                    <div className="form-group" style={{ marginBottom: 12 }}>
                      <label>Current Streak: {simForm.streak_days} days</label>
                      <input type="range" min="0" max="30" value={simForm.streak_days} onChange={(e) => setSimForm({ ...simForm, streak_days: Number(e.target.value) })} />
                    </div>
                    <div className="form-group" style={{ marginBottom: 16 }}>
                      <label>Goal Difficulty: {simForm.difficulty}/5</label>
                      <input type="range" min="1" max="5" value={simForm.difficulty} onChange={(e) => setSimForm({ ...simForm, difficulty: Number(e.target.value) })} />
                    </div>

                    {simResult && (
                      <div className="cluster-card">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <strong>Simulated Outcome</strong>
                          <span className="pill">{simResult.verdict}</span>
                        </div>
                        <div className="kpi-value mono" style={{ marginTop: 10 }}>
                          {simResult.ensemble_probability}%
                        </div>
                        <div style={{ fontSize: '0.84rem', color: '#94a3b8' }}>
                          XGBoost: {simResult.xgb_probability}% · Random Forest: {simResult.rf_probability}%
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'forecast' && (
                <div>
                  <div className="grid-equal">
                    <div className="card">
                      <div className="card-title">
                        <h3>Productivity Forecast (14 Days)</h3>
                        <span className="pill">{data.forecast.productivity_trend}</span>
                      </div>
                      <ForecastChart
                        history={data.logs}
                        forecast={data.forecast.series}
                        metricKey="productivity_score"
                        forecastKey="predicted_productivity"
                        label="Productivity Score (0-100)"
                        color="#34d399"
                      />
                    </div>
                    <div className="card">
                      <div className="card-title">
                        <h3>Expense Forecast (14 Days)</h3>
                        <span className="pill warn">{data.forecast.expense_trend}</span>
                      </div>
                      <ForecastChart
                        history={data.logs}
                        forecast={data.forecast.series}
                        metricKey="expenses"
                        forecastKey="predicted_expenses"
                        label="Projected Daily Spend"
                        color="#a78bfa"
                      />
                    </div>
                  </div>
                  <div className="card">
                    <div className="card-title">
                      <h3>14-Day Forecast Table</h3>
                    </div>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Projected Productivity</th>
                            <th>Projected Expenses</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.forecast.series.map((row) => (
                            <tr key={row.log_date}>
                              <td className="mono">{row.log_date}</td>
                              <td className="mono">{row.predicted_productivity}/100</td>
                              <td className="mono">{row.predicted_expenses}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'journal' && (
                <div className="grid-2">
                  <div className="card">
                    <div className="card-title">
                      <h3>Record Decision</h3>
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!decisionForm.title.trim()) return;
                        postAndRefresh('/api/decisions', decisionForm);
                        setDecisionForm({ ...decisionForm, title: '', chosen_option: '', expected_outcome: '' });
                      }}
                    >
                      <div className="form-group" style={{ marginBottom: 10 }}>
                        <label>Decision Title</label>
                        <input value={decisionForm.title} onChange={(e) => setDecisionForm({ ...decisionForm, title: e.target.value })} placeholder="e.g., Block notifications before noon" />
                      </div>
                      <div className="form-grid">
                        <div className="form-group">
                          <label>Category</label>
                          <select value={decisionForm.category} onChange={(e) => setDecisionForm({ ...decisionForm, category: e.target.value })}>
                            <option>Productivity</option>
                            <option>Finance</option>
                            <option>Health</option>
                            <option>Career</option>
                          </select>
                        </div>
                        <div className="form-group">
                          <label>Date</label>
                          <input type="date" value={decisionForm.decision_date} onChange={(e) => setDecisionForm({ ...decisionForm, decision_date: e.target.value })} />
                        </div>
                      </div>
                      <div className="form-group" style={{ marginTop: 10 }}>
                        <label>Chosen Option</label>
                        <input value={decisionForm.chosen_option} onChange={(e) => setDecisionForm({ ...decisionForm, chosen_option: e.target.value })} />
                      </div>
                      <div className="form-group" style={{ marginTop: 10 }}>
                        <label>Expected Outcome</label>
                        <input value={decisionForm.expected_outcome} onChange={(e) => setDecisionForm({ ...decisionForm, expected_outcome: e.target.value })} />
                      </div>
                      <button className="btn" type="submit" style={{ marginTop: 12, width: '100%' }}>
                        Log Decision
                      </button>
                    </form>
                  </div>

                  <div className="card">
                    <div className="card-title">
                      <h3>Decision History &amp; Outcomes</h3>
                    </div>
                    {data.decisions.map((d) => {
                      const draft = outcomeDrafts[d.id] || { actual_outcome: '', outcome_rating: 4, lessons_learned: '' };
                      return (
                        <div key={d.id} className="cluster-card">
                          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                            <strong>{d.title}</strong>
                            <span className={`pill ${d.outcome_rating >= 4 ? '' : d.outcome_rating > 0 ? 'danger' : 'warn'}`}>
                              {d.outcome_rating > 0 ? `${d.outcome_rating}/5` : 'Pending'}
                            </span>
                          </div>
                          <div style={{ fontSize: '0.82rem', color: '#94a3b8' }}>
                            {d.category} · {d.decision_date} · Choice: {d.chosen_option}
                          </div>
                          {d.actual_outcome && (
                            <p style={{ fontSize: '0.83rem', color: '#cbd5e1', marginTop: 6 }}>Outcome: {d.actual_outcome}</p>
                          )}
                          {d.lessons_learned && (
                            <p style={{ fontSize: '0.78rem', color: '#34d399', marginTop: 4 }}>Lesson: {d.lessons_learned}</p>
                          )}
                          {d.outcome_rating === 0 && (
                            <div style={{ marginTop: 10, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <input
                                placeholder="Actual outcome..."
                                value={draft.actual_outcome}
                                onChange={(e) =>
                                  setOutcomeDrafts({ ...outcomeDrafts, [d.id]: { ...draft, actual_outcome: e.target.value } })
                                }
                              />
                              <button
                                className="btn btn-sm"
                                onClick={() => postAndRefresh(`/api/decisions/${d.id}/outcome`, draft)}
                              >
                                Save Outcome
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )
        )}
      </main>
    </div>
  );
}
