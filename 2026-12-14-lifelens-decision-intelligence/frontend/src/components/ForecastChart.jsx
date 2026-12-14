import React from 'react';

export default function ForecastChart({ history, forecast, metricKey, forecastKey, label, color = '#34d399' }) {
  const actualPts = (history || []).slice(-18).map((d) => ({
    date: d.log_date,
    val: Number(d[metricKey]),
    kind: 'actual'
  }));
  const predPts = (forecast || []).map((d) => ({
    date: d.log_date,
    val: Number(d[forecastKey]),
    kind: 'forecast'
  }));

  const all = [...actualPts, ...predPts];
  if (!all.length) {
    return <div style={{ color: '#94a3b8', fontSize: '0.88rem' }}>No time-series points available.</div>;
  }

  const width = 560;
  const height = 210;
  const padL = 42;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const vals = all.map((p) => p.val);
  const minVal = Math.min(...vals) * 0.9;
  const maxVal = Math.max(...vals) * 1.08 || 100;
  const span = Math.max(1, maxVal - minVal);

  const toX = (idx) => padL + (idx / Math.max(1, all.length - 1)) * innerW;
  const toY = (v) => padT + innerH - ((v - minVal) / span) * innerH;

  const actualPath = actualPts
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.val).toFixed(1)}`)
    .join(' ');

  const splitIdx = Math.max(0, actualPts.length - 1);
  const forecastSeries = actualPts.length ? [actualPts[splitIdx], ...predPts] : predPts;
  const forecastPath = forecastSeries
    .map((p, i) => {
      const globalIdx = splitIdx + i;
      return `${i === 0 ? 'M' : 'L'} ${toX(globalIdx).toFixed(1)} ${toY(p.val).toFixed(1)}`;
    })
    .join(' ');

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: '0.82rem', color: '#94a3b8' }}>
        <span>{label}</span>
        <span>
          <span style={{ color }}>● Actual</span> &nbsp;&nbsp;
          <span style={{ color: '#38bdf8' }}>┈ 14-Day Forecast</span>
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        {[0, 0.5, 1].map((t) => {
          const y = padT + innerH * (1 - t);
          const tickVal = Math.round(minVal + span * t);
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="rgba(148,163,184,0.14)" strokeDasharray="3 3" />
              <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10" fill="#64748b">
                {tickVal}
              </text>
            </g>
          );
        })}

        {actualPts.length > 0 && (
          <line
            x1={toX(splitIdx)}
            y1={padT}
            x2={toX(splitIdx)}
            y2={height - padB}
            stroke="rgba(148,163,184,0.28)"
            strokeDasharray="4 4"
          />
        )}

        <path d={actualPath} fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" />
        <path d={forecastPath} fill="none" stroke="#38bdf8" strokeWidth="2.5" strokeDasharray="6 4" strokeLinecap="round" />

        {actualPts.map((p, i) => (
          <circle key={`a-${i}`} cx={toX(i)} cy={toY(p.val)} r="3" fill={color}>
            <title>{`${p.date}: ${p.val}`}</title>
          </circle>
        ))}
        {predPts.map((p, i) => (
          <circle key={`f-${i}`} cx={toX(splitIdx + 1 + i)} cy={toY(p.val)} r="3" fill="#38bdf8">
            <title>{`${p.date} (Forecast): ${p.val}`}</title>
          </circle>
        ))}

        <text x={padL} y={height - 6} fontSize="10" fill="#64748b">
          {all[0].date}
        </text>
        <text x={width - padR} y={height - 6} textAnchor="end" fontSize="10" fill="#64748b">
          {all[all.length - 1].date}
        </text>
      </svg>
    </div>
  );
}
