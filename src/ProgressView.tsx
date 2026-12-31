import { useEffect, useId, useRef, useState } from 'react';
import { ChartNoAxesCombined, Database, Download, Trash2, Trophy, X } from 'lucide-react';
import { MODES } from './types';
import type { Mode, SessionResult } from './types';
import {
  formatAccuracy,
  getBest,
  isLowerBetter,
  metricName,
  scoreLabel,
  scoreValue,
  settingsKey,
} from './progress';

interface ProgressViewProps {
  sessions: SessionResult[];
  onReset(): void;
  onPractice(): void;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const shortDateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function safeTimeMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function formatDateSafe(formatter: Intl.DateTimeFormat, iso: string, fallback = '—'): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return fallback;
  return formatter.format(new Date(ms));
}

function isSameCalendarDay(aIso: string, bIso: string): boolean {
  const aMs = Date.parse(aIso);
  const bMs = Date.parse(bIso);
  if (!Number.isFinite(aMs) || !Number.isFinite(bMs)) return false;
  const a = new Date(aMs);
  const b = new Date(bMs);
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

function configLabel(result: SessionResult): string {
  if (result.mode === 'reaction') {
    return result.reactionStyle === 'rounds' ? '5 valid attempts' : `${result.settings.duration}s · Timed reactions`;
  }
  const size = `${result.settings.size[0].toUpperCase()}${result.settings.size.slice(1)} targets`;
  const base = `${result.settings.duration}s · ${size}`;
  const speed = result.mode === 'tracking' ? ` · ${result.settings.speed[0].toUpperCase()}${result.settings.speed.slice(1)} speed` : '';
  const aim = result.aim
    ? ` · Archived FPS: ${result.aim.game === 'valorant' ? 'Valorant' : 'CS2'} · ${result.aim.sensitivity} sens · ${result.aim.dpi} DPI · ${result.aim.inputUnitsPerCm.toFixed(1)} units/cm`
    : '';
  return `${base}${speed}${aim}`;
}

function ScoreChart({ sessions, mode, best }: { sessions: SessionResult[]; mode: Mode; best?: SessionResult }) {
  const id = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const points = sessions
    .map((session) => ({ session, score: scoreValue(session) }))
    .filter((point): point is { session: SessionResult; score: number } => point.score !== null)
    .sort((a, b) => safeTimeMs(a.session.completedAt) - safeTimeMs(b.session.completedAt));
  const lowerIsBetter = isLowerBetter(mode);

  if (!points.length) {
    return (
      <div className="progress-chart-empty">
        <ChartNoAxesCombined size={32} aria-hidden="true" />
        <h3>No scored sessions yet</h3>
        <p className="muted">
          {sessions.length ? 'No valid scores recorded for these settings.' : 'No saved sessions with these settings.'}
        </p>
      </div>
    );
  }

  const values = points.map((point) => point.score);
  const lowest = Math.min(...values);
  const highest = Math.max(...values);
  const padding = highest === lowest ? Math.max(1, highest * 0.1) : (highest - lowest) * 0.15;
  const min = Math.max(0, lowest - padding);
  const rawMax = highest + padding;
  const max = mode === 'tracking' ? Math.min(100, rawMax) : rawMax;
  const span = max - min || 1;
  const left = 66;
  const right = 694;
  const top = 22;
  const bottom = 190;
  const coordinates = points.map((point, index) => ({
    ...point,
    x: points.length === 1 ? (left + right) / 2 : left + index / (points.length - 1) * (right - left),
    y: bottom - (point.score - min) / span * (bottom - top),
  }));
  const path = coordinates.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
  const first = points[0].session;
  const latest = points[points.length - 1].session;
  const sameDay = isSameCalendarDay(first.completedAt, latest.completedAt);
  const formatAxisDate = (iso: string) =>
    sameDay
      ? `${formatDateSafe(shortDateFormat, iso)}, ${formatDateSafe(timeFormat, iso)}`
      : formatDateSafe(shortDateFormat, iso);

  const units = mode === 'tracking' ? '%' : mode === 'target' ? ' hits/s' : ' ms';
  const modeLabel = (MODES.find((item) => item.id === mode) ?? MODES[0]).name.toLowerCase();
  const summary = `${points.length} scored ${modeLabel} sessions with matching settings. First score: ${scoreLabel(first)} on ${formatDateSafe(dateFormat, first.completedAt)}. Latest: ${scoreLabel(latest)} on ${formatDateSafe(dateFormat, latest.completedAt)}.${best ? ` All-time best: ${scoreLabel(best)}.` : ''} ${lowerIsBetter ? 'Lower' : 'Higher'} is better. Points are ordered by session, not elapsed calendar time.`;

  const seenTickLabels = new Set<string>();
  const yTicks = [0, 0.5, 1].map((fraction) => {
    const y = top + fraction * (bottom - top);
    const value = max - fraction * (max - min);
    const label = value.toFixed(mode === 'target' ? 1 : 0);
    const showLabel = !seenTickLabels.has(label);
    if (showLabel) seenTickLabels.add(label);
    return { fraction, y, label, showLabel };
  });

  const selectedPoint = coordinates.find((point) => point.session.id === selectedId) ?? null;

  return (
    <>
      <svg className="progress-chart-svg" viewBox="0 0 720 234" role="img" aria-labelledby={`${id}-title ${id}-description`}>
        <title id={`${id}-title`}>{metricName(mode)} history</title>
        <desc id={`${id}-description`}>{summary}</desc>
        {yTicks.map((tick) => (
          <g key={tick.fraction}>
            <line className="chart-grid-line" x1={left} x2={right} y1={tick.y} y2={tick.y} />
            {tick.showLabel && (
              <text className="chart-axis-label" x={left - 12} y={tick.y + 4} textAnchor="end">
                {tick.label}
              </text>
            )}
          </g>
        ))}
        {coordinates.length > 1 && <path className="chart-area" d={`${path} L ${right} ${bottom} L ${left} ${bottom} Z`} />}
        <path className="chart-line" d={path} fill="none" />
        {coordinates.map((point) => {
          const isBest = point.session.id === best?.id;
          const isSelected = point.session.id === selectedPoint?.session.id;
          const dateStr = formatDateSafe(dateFormat, point.session.completedAt);
          const timeStr = formatDateSafe(timeFormat, point.session.completedAt);
          const pointLabel = `${dateStr}, ${timeStr}: ${scoreLabel(point.session)}${isBest ? ' · All-time best' : ''}`;
          return (
            <circle
              key={point.session.id}
              className={isBest ? 'chart-point chart-point-best' : 'chart-point'}
              cx={point.x}
              cy={point.y}
              r={isSelected ? 6 : isBest ? 5 : 3.5}
              tabIndex={0}
              role="button"
              aria-pressed={isSelected}
              aria-label={pointLabel}
              style={{ cursor: 'pointer' }}
              onClick={() => setSelectedId(point.session.id)}
              onFocus={() => setSelectedId(point.session.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  setSelectedId(point.session.id);
                }
              }}
            >
              <title>{pointLabel}</title>
            </circle>
          );
        })}
        <text
          className="chart-axis-label"
          x={points.length === 1 ? (left + right) / 2 : left}
          y={218}
          textAnchor={points.length === 1 ? 'middle' : undefined}
        >
          {formatAxisDate(first.completedAt)}
        </text>
        {points.length > 1 && (
          <text className="chart-axis-label" x={right} y={218} textAnchor="end">
            {formatAxisDate(latest.completedAt)}
          </text>
        )}
        <text className="chart-unit-label" x={left} y={12}>{units.trim()}</text>
      </svg>
      <div className="progress-chart-caption muted">
        <span><span className="chart-legend-dot" />Session score · {lowerIsBetter ? 'Lower' : 'Higher'} is better</span>
        <span>
          {points.length} scored session{points.length === 1 ? '' : 's'}
          {points.length !== sessions.length ? ` · ${sessions.length - points.length} without a valid score` : ''}
        </span>
      </div>
      <p className="progress-chart-note muted" aria-live="polite">
        {selectedPoint
          ? `Selected session: ${formatDateSafe(dateFormat, selectedPoint.session.completedAt)}, ${formatDateSafe(timeFormat, selectedPoint.session.completedAt)} — ${scoreLabel(selectedPoint.session)}${selectedPoint.session.id === best?.id ? ' (All-time best)' : ''}.`
          : 'Click or focus a point on the chart to inspect its date and score.'}
      </p>
      <p className="progress-chart-note muted">
        Each point uses the same test settings. Mouse settings, screen size, display refresh rate, and hardware still affect comparisons.
      </p>
    </>
  );
}

export default function ProgressView({ sessions, onReset, onPractice }: ProgressViewProps) {
  const [mode, setMode] = useState<Mode>(sessions[0]?.mode ?? 'target');
  const [groupKey, setGroupKey] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const prevCountRef = useRef(sessions.length);
  const dialogTitle = useId();
  const dialogDescription = useId();
  const filterId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (confirmReset) {
      if (!dialog.open) dialog.showModal();
      cancelRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [confirmReset]);

  useEffect(() => {
    if (prevCountRef.current > 0 && sessions.length === 0) {
      headingRef.current?.focus();
    }
    prevCountRef.current = sessions.length;
  }, [sessions.length]);

  const exportJson = () => {
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), sessions }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `warmup-progress-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const groups = new Map<string, SessionResult>();
  for (const session of [...sessions].sort((a, b) => safeTimeMs(b.completedAt) - safeTimeMs(a.completedAt))) {
    if (session.mode !== mode) continue;
    const key = settingsKey(session);
    if (!groups.has(key)) groups.set(key, session);
  }
  const selectedKey = groups.has(groupKey) ? groupKey : groups.keys().next().value ?? '';
  const selectedConfig = groups.get(selectedKey);
  const filtered = sessions
    .filter((session) => settingsKey(session) === selectedKey)
    .sort((a, b) => safeTimeMs(b.completedAt) - safeTimeMs(a.completedAt));
  const best = selectedConfig ? getBest(sessions, selectedConfig) : undefined;
  const latest = filtered[0];
  const modeName = MODES.find((item) => item.id === mode)?.name ?? 'Practice';

  return (
    <section className="progress-view" aria-labelledby="progress-heading">
      <div className="section-heading progress-heading">
        <div>
          <h1 id="progress-heading" ref={headingRef} tabIndex={-1}>Progress</h1>
          <p className="muted">Saved scores and session history, grouped by drill and settings.</p>
        </div>
        {sessions.length > 0 && (
          <div className="progress-actions">
            <button className="btn btn-secondary button-secondary" type="button" onClick={exportJson}>
              <Download size={16} aria-hidden="true" /> Export JSON
            </button>
            <button className="btn btn-secondary progress-reset" type="button" onClick={() => setConfirmReset(true)}>
              <Trash2 size={16} aria-hidden="true" /> Clear cursor history
            </button>
          </div>
        )}
      </div>

      {sessions.length === 0 ? (
        <div className="panel progress-empty">
          <div className="progress-empty-icon"><ChartNoAxesCombined size={38} aria-hidden="true" /></div>
          <h2>No saved sessions</h2>
          <p className="muted">Complete a drill to save its results on this device.</p>
          <button className="btn btn-primary" type="button" onClick={onPractice}>Choose a drill</button>
        </div>
      ) : (
        <>
          <div className="panel progress-filters">
            <div className="progress-filter-fields">
              <label className="progress-filter" htmlFor={`${filterId}-mode`}>
                <span className="eyebrow">Practice mode</span>
                <select
                  id={`${filterId}-mode`}
                  value={mode}
                  onChange={(event) => {
                    setMode(event.target.value as Mode);
                    setGroupKey('');
                  }}
                >
                  {MODES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <label className="progress-filter" htmlFor={`${filterId}-settings`}>
                <span className="eyebrow">Matching settings</span>
                <select
                  id={`${filterId}-settings`}
                  value={selectedKey}
                  disabled={groups.size === 0}
                  onChange={(event) => setGroupKey(event.target.value)}
                >
                  {groups.size === 0
                    ? <option value="">No sessions in this mode</option>
                    : [...groups.entries()].map(([key, config]) => (
                      <option key={key} value={key}>{configLabel(config)}</option>
                    ))}
                </select>
              </label>
            </div>
            <p className="muted progress-filter-note">
              {selectedConfig?.aim
                ? 'Archived results are read-only and are not compared with current cursor practice.'
                : 'Only identical test settings are compared. Guided and solo sessions count together.'}
            </p>
          </div>

          <div className="stat-grid progress-stats">
            <div className="stat-card">
              <span className="progress-stat-label">Saved sessions</span>
              <strong className="metric-value">{sessions.length}</strong>
              <span className="muted">Across cursor drills</span>
            </div>
            <div className="stat-card">
              <span className="progress-stat-label">Personal best</span>
              <strong className="metric-value">{best ? scoreLabel(best) : '—'}</strong>
              <span className="muted">
                {best ? formatDateSafe(dateFormat, best.completedAt) : 'No valid score for these settings'}
              </span>
            </div>
            <div className="stat-card">
              <span className="progress-stat-label">Latest score</span>
              <strong className="metric-value">{latest ? scoreLabel(latest) : '—'}</strong>
              <span className="muted">
                {latest ? formatDateSafe(dateFormat, latest.completedAt) : 'No sessions for these settings'}
              </span>
            </div>
          </div>

          <div className="panel progress-chart-panel">
            <div className="section-heading">
              <h2>{metricName(mode)} history</h2>
              <span className="progress-mode-badge">{modeName}</span>
            </div>
            <ScoreChart sessions={filtered} mode={mode} best={best} />
          </div>

          <div className="panel progress-history-panel">
            <div className="section-heading">
              <h2>Session history</h2>
              <span className="muted">{filtered.length} matching session{filtered.length === 1 ? '' : 's'}</span>
            </div>
            {filtered.length > 0 ? (
              <div className="progress-table-wrap" tabIndex={0} role="region" aria-label="Scrollable session history">
                <table className="progress-table">
                  <caption className="sr-only">
                    Saved {modeName.toLowerCase()} sessions with {selectedConfig ? configLabel(selectedConfig) : 'matching settings'}, newest first. Personal bests are marked.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Practice</th>
                      <th scope="col">Settings</th>
                      <th scope="col">{metricName(mode)}</th>
                      <th scope="col">{mode === 'reaction' ? 'Attempts' : 'Accuracy'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((session) => {
                      const attempts = session.hits + session.misses;
                      const accuracy = attempts > 0 ? formatAccuracy(session.hits / attempts * 100) : '—';
                      return (
                        <tr key={session.id} className={session.id === best?.id ? 'progress-best-row' : undefined}>
                          <td>
                            <time dateTime={Number.isFinite(Date.parse(session.completedAt)) ? session.completedAt : undefined}>
                              <span>{formatDateSafe(dateFormat, session.completedAt)}</span>
                              <small className="muted">{formatDateSafe(timeFormat, session.completedAt)}</small>
                            </time>
                          </td>
                          <td>
                            <span>{modeName}</span>
                            {session.guided && <small className="muted">Guided warmup</small>}
                          </td>
                          <td className="muted">{configLabel(session)}</td>
                          <td>
                            <span className="mono progress-score">{scoreLabel(session)}</span>
                            {session.id === best?.id && (
                              <>
                                {' '}
                                <span className="progress-best-badge">
                                  <Trophy size={11} aria-hidden="true" /> Best
                                </span>
                              </>
                            )}
                          </td>
                          <td>
                            {session.mode === 'target' || session.mode === 'flick' ? (
                              <>
                                <span className="mono">{accuracy}</span>
                                <small className="muted">{session.hits} hits · {session.misses} misses</small>
                              </>
                            ) : session.mode === 'reaction' ? (
                              <>
                                <span>{session.reactionTimes.length} valid</span>
                                <small className="muted">{session.premature} early</small>
                              </>
                            ) : (
                              <span className="muted">Not applicable</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="progress-history-empty muted">No saved sessions for this mode.</p>
            )}
            <p className="progress-storage-note muted">
              <Database size={13} aria-hidden="true" />
              Stored locally: your latest 60 cursor sessions, plus all-time bests for every settings group. Older bests remain in history.
            </p>
          </div>
        </>
      )}

      <dialog
        ref={dialogRef}
        className="progress-reset-dialog"
        aria-labelledby={dialogTitle}
        aria-describedby={dialogDescription}
        onCancel={() => setConfirmReset(false)}
        onClose={() => setConfirmReset(false)}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const clickedOutside =
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom;
          if (event.target === event.currentTarget && clickedOutside) {
            setConfirmReset(false);
          }
        }}
      >
        <button
          type="button"
          className="progress-dialog-close"
          aria-label="Cancel clearing history"
          onClick={() => setConfirmReset(false)}
        >
          <X size={20} aria-hidden="true" />
        </button>
        <div className="progress-dialog-icon"><Trash2 size={26} aria-hidden="true" /></div>
        <h2 id={dialogTitle}>Clear cursor history?</h2>
        <p id={dialogDescription} className="muted">
          This removes saved cursor sessions and their personal bests from this device. It cannot be undone. Tile scores and practice settings will stay the same.
        </p>
        <div className="progress-dialog-actions">
          <button ref={cancelRef} className="btn btn-secondary" type="button" onClick={() => setConfirmReset(false)}>
            Cancel
          </button>
          <button
            className="btn btn-danger"
            type="button"
            onClick={() => {
              setConfirmReset(false);
              onReset();
            }}
          >
            <Trash2 size={16} aria-hidden="true" /> Clear cursor history
          </button>
        </div>
      </dialog>
    </section>
  );
}
