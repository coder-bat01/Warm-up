import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  ChartNoAxesCombined,
  Database,
  Download,
  Grid2X2,
  MousePointer2,
  Trash2,
  Trophy,
  X,
} from 'lucide-react';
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
import { getTileBest, tileScoreLabel } from './tileProgress';
import { PATTERN_COUNT, TILE_MODES } from './tileTypes';
import type { TileMode, TileRun } from './tileTypes';

interface ProgressViewProps {
  sessions: SessionResult[];
  tileRuns: TileRun[];
  onReset(): void;
  onResetTiles(): void;
  onPractice(): void;
}

type HubTab = 'cursor' | 'tiles';
type ResetTarget = 'cursor' | 'tiles' | null;

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const shortDateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

const TILE_END_LABELS: Record<TileRun['reason'], string> = {
  white: 'White tile tapped',
  timeout: 'Time’s up',
  complete: 'All patterns cleared',
};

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

function chartTone(mode: Mode): 'emerald' | 'orange' {
  return mode === 'reaction' || mode === 'tracking' ? 'emerald' : 'orange';
}

function formatScoreDelta(diff: number, mode: Mode): string {
  const sign = diff > 0 ? '+' : '−';
  const abs = Math.abs(diff);
  if (mode === 'target') return `${sign}${abs.toFixed(2)} hits/s`;
  if (mode === 'tracking') return `${sign}${abs.toFixed(1)}%`;
  return `${sign}${Math.round(abs)} ms`;
}

function isEssentiallyEqual(a: number, b: number, mode: Mode): boolean {
  const epsilon = mode === 'target' ? 0.005 : mode === 'tracking' ? 0.05 : 0.5;
  return Math.abs(a - b) < epsilon;
}

function getCursorDelta(
  latest: SessionResult | undefined,
  best: SessionResult | undefined,
  filtered: SessionResult[],
  mode: Mode,
): { label: string; tone: 'better' | 'worse' | 'neutral'; note?: string } | null {
  if (!latest || !best) return null;
  const latestVal = scoreValue(latest);
  const bestVal = scoreValue(best);
  if (latestVal === null || bestVal === null) return null;

  if (latest.id === best.id || isEssentiallyEqual(latestVal, bestVal, mode)) {
    const others = filtered.filter((s) => s.id !== latest.id && scoreValue(s) !== null);
    if (others.length > 0 && latest.id === best.id) {
      const prevBest = others.reduce<SessionResult | undefined>((acc, cur) => {
        if (!acc) return cur;
        const cVal = scoreValue(cur)!;
        const aVal = scoreValue(acc)!;
        return (isLowerBetter(mode) ? cVal < aVal : cVal > aVal) ? cur : acc;
      }, undefined);
      const prevVal = prevBest ? scoreValue(prevBest) : null;
      if (prevVal !== null && !isEssentiallyEqual(latestVal, prevVal, mode)) {
        return {
          label: 'Personal best',
          tone: 'better',
          note: `${formatScoreDelta(latestVal - prevVal, mode)} vs prev PB`,
        };
      }
    }
    return { label: 'Personal best', tone: 'better' };
  }

  const diff = latestVal - bestVal;
  const better = isLowerBetter(mode) ? diff < 0 : diff > 0;
  return {
    label: `${formatScoreDelta(diff, mode)} vs PB`,
    tone: better ? 'better' : 'worse',
  };
}

function tileDisplayScore(run: TileRun): string {
  if (run.mode === 'pattern' && run.reason !== 'complete') {
    return `${run.taps} / ${PATTERN_COUNT * 4} tiles`;
  }
  return tileScoreLabel(run);
}

function getTileDelta(
  latest: TileRun | undefined,
  best: TileRun | undefined,
  mode: TileMode,
): { label: string; tone: 'better' | 'worse' } | null {
  if (!latest || !best) return null;
  if (mode === 'pattern') {
    if (latest.reason !== 'complete') return null;
    if (latest.id === best.id || Math.abs(latest.activeMs - best.activeMs) < 5) {
      return { label: 'Personal best', tone: 'better' };
    }
    const diffSec = (latest.activeMs - best.activeMs) / 1000;
    const sign = diffSec > 0 ? '+' : '−';
    return {
      label: `${sign}${Math.abs(diffSec).toFixed(2)} s vs PB`,
      tone: diffSec < 0 ? 'better' : 'worse',
    };
  }
  if (latest.id === best.id || latest.taps === best.taps) {
    return { label: 'Personal best', tone: 'better' };
  }
  const diff = latest.taps - best.taps;
  const sign = diff > 0 ? '+' : '−';
  return {
    label: `${sign}${Math.abs(diff)} ${Math.abs(diff) === 1 ? 'tile' : 'tiles'} vs PB`,
    tone: diff > 0 ? 'better' : 'worse',
  };
}

function downloadJson(filename: string, payload: unknown): void {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function ScoreChart({ sessions, mode, best }: { sessions: SessionResult[]; mode: Mode; best?: SessionResult }) {
  const id = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const points = sessions
    .map((session) => ({ session, score: scoreValue(session) }))
    .filter((point): point is { session: SessionResult; score: number } => point.score !== null)
    .sort((a, b) => safeTimeMs(a.session.completedAt) - safeTimeMs(b.session.completedAt));
  const lowerIsBetter = isLowerBetter(mode);
  const tone = chartTone(mode);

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
  const top = 24;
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
    <div className="progress-chart-wrap" data-tone={tone}>
      <svg className="progress-chart-svg" viewBox="0 0 720 236" role="img" aria-labelledby={`${id}-title ${id}-description`}>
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
              r={isSelected ? 6.5 : isBest ? 5.5 : 4}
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
          y={220}
          textAnchor={points.length === 1 ? 'middle' : undefined}
        >
          {formatAxisDate(first.completedAt)}
        </text>
        {points.length > 1 && (
          <text className="chart-axis-label" x={right} y={220} textAnchor="end">
            {formatAxisDate(latest.completedAt)}
          </text>
        )}
        <text className="chart-unit-label" x={left} y={13}>{units.trim()}</text>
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
    </div>
  );
}

function CursorProgressPanel({
  sessions,
  onPractice,
}: {
  sessions: SessionResult[];
  onPractice(): void;
}) {
  const [mode, setMode] = useState<Mode>(sessions[0]?.mode ?? 'target');
  const [groupKey, setGroupKey] = useState('');
  const filterId = useId();

  if (sessions.length === 0) {
    return (
      <div className="progress-card progress-empty">
        <div className="progress-empty-icon"><ChartNoAxesCombined size={38} aria-hidden="true" /></div>
        <h2>No saved cursor sessions</h2>
        <p className="muted">Complete a cursor drill to save its results on this device.</p>
        <button className="btn btn-primary" type="button" onClick={onPractice}>Choose a drill</button>
      </div>
    );
  }

  const groups = new Map<string, SessionResult>();
  for (const session of [...sessions].sort((a, b) => safeTimeMs(b.completedAt) - safeTimeMs(a.completedAt))) {
    if (session.mode !== mode) continue;
    const key = settingsKey(session);
    if (!groups.has(key)) groups.set(key, session);
  }
  const selectedKey = groups.has(groupKey) ? groupKey : groups.keys().next().value ?? '';
  const selectedConfig = groups.get(selectedKey);
  const filtered = selectedKey
    ? sessions
        .filter((session) => settingsKey(session) === selectedKey)
        .sort((a, b) => safeTimeMs(b.completedAt) - safeTimeMs(a.completedAt))
    : [];
  const best = selectedConfig ? getBest(sessions, selectedConfig) : undefined;
  const latest = filtered[0];
  const modeName = MODES.find((item) => item.id === mode)?.name ?? 'Practice';
  const latestDelta = getCursorDelta(latest, best, filtered, mode);

  return (
    <>
      <div className="progress-card progress-filters">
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

      <div className="summary-strip progress-stats">
        <div className="summary-card">
          <span className="summary-label">Matching sessions</span>
          <strong className="summary-value mono">{filtered.length}</strong>
          <span className="summary-sub">
            {filtered.length !== sessions.length
              ? `${sessions.length} total saved across cursor drills`
              : `Saved in ${modeName}`}
          </span>
        </div>
        <div className="summary-card">
          <span className="summary-label">Personal best</span>
          <strong className="summary-value mono">{best ? scoreLabel(best) : '—'}</strong>
          <span className="summary-sub">
            {best ? formatDateSafe(dateFormat, best.completedAt) : 'No valid score for these settings'}
          </span>
        </div>
        <div className="summary-card">
          <span className="summary-label">
            <span>Latest score</span>
            {latestDelta && (
              <span className={`delta-badge ${latestDelta.tone === 'better' ? 'is-better' : 'is-worse'}`}>
                {latestDelta.label}
              </span>
            )}
          </span>
          <strong className="summary-value mono">{latest ? scoreLabel(latest) : '—'}</strong>
          <span className="summary-sub">
            {latest
              ? `${latestDelta?.note ? `${latestDelta.note} · ` : ''}${formatDateSafe(dateFormat, latest.completedAt)}`
              : 'No sessions for these settings'}
          </span>
        </div>
      </div>

      <div className="progress-card progress-chart-panel">
        <div className="section-heading">
          <h2>{metricName(mode)} history</h2>
          <span className="progress-mode-badge">{modeName}</span>
        </div>
        <ScoreChart sessions={filtered} mode={mode} best={best} />
      </div>

      <div className="progress-card progress-history-panel">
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
                  const validTime = Number.isFinite(Date.parse(session.completedAt));
                  return (
                    <tr key={session.id} className={session.id === best?.id ? 'progress-best-row' : undefined}>
                      <td>
                        <time dateTime={validTime ? session.completedAt : undefined}>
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
                          <span className="progress-best-badge">
                            <Trophy size={12} aria-hidden="true" /> Best
                          </span>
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
          <Database size={14} aria-hidden="true" />
          Stored locally: your latest 60 cursor sessions, plus all-time bests for every settings group. Older bests remain in history.
        </p>
      </div>
    </>
  );
}

function TileProgressPanel({
  tileRuns,
  onPractice,
}: {
  tileRuns: TileRun[];
  onPractice(): void;
}) {
  const [tileMode, setTileMode] = useState<TileMode>(tileRuns[0]?.mode ?? 'frenzy');
  const filterId = useId();

  if (tileRuns.length === 0) {
    return (
      <div className="progress-card progress-empty">
        <div className="progress-empty-icon"><Grid2X2 size={38} aria-hidden="true" /></div>
        <h2>No saved tile runs</h2>
        <p className="muted">Complete a Don’t tap round to save its score on this device.</p>
        <button className="btn btn-primary" type="button" onClick={onPractice}>Choose a drill</button>
      </div>
    );
  }

  const selectedMeta = TILE_MODES.find((item) => item.id === tileMode) ?? TILE_MODES[0];
  const filtered = tileRuns
    .filter((run) => run.mode === tileMode)
    .sort((a, b) => safeTimeMs(b.completedAt) - safeTimeMs(a.completedAt));
  const best = getTileBest(tileRuns, tileMode);
  const latest = filtered[0];
  const latestDelta = getTileDelta(latest, best, tileMode);

  return (
    <>
      <div className="progress-card progress-filters">
        <div className="progress-filter-fields">
          <label className="progress-filter" htmlFor={`${filterId}-tile-mode`}>
            <span className="eyebrow">Tile mode</span>
            <select
              id={`${filterId}-tile-mode`}
              value={tileMode}
              onChange={(event) => setTileMode(event.target.value as TileMode)}
            >
              {TILE_MODES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        </div>
        <p className="muted progress-filter-note">{selectedMeta.rule}.</p>
      </div>

      <div className="summary-strip progress-stats">
        <div className="summary-card">
          <span className="summary-label">Matching runs</span>
          <strong className="summary-value mono">{filtered.length}</strong>
          <span className="summary-sub">
            {filtered.length !== tileRuns.length
              ? `${tileRuns.length} total saved across Don’t tap`
              : `Saved in ${selectedMeta.name}`}
          </span>
        </div>
        <div className="summary-card">
          <span className="summary-label">Personal best</span>
          <strong className="summary-value mono">{best ? tileScoreLabel(best) : '—'}</strong>
          <span className="summary-sub">
            {best
              ? formatDateSafe(dateFormat, best.completedAt)
              : tileMode === 'pattern'
                ? 'Finish all 10 patterns to set a best time'
                : 'No saved runs for this mode'}
          </span>
        </div>
        <div className="summary-card">
          <span className="summary-label">
            <span>Latest run</span>
            {latestDelta && (
              <span className={`delta-badge ${latestDelta.tone === 'better' ? 'is-better' : 'is-worse'}`}>
                {latestDelta.label}
              </span>
            )}
          </span>
          <strong className="summary-value mono">{latest ? tileDisplayScore(latest) : '—'}</strong>
          <span className="summary-sub">
            {latest
              ? `${TILE_END_LABELS[latest.reason]} · ${formatDateSafe(dateFormat, latest.completedAt)}`
              : 'No runs for this mode'}
          </span>
        </div>
      </div>

      <div className="progress-card progress-history-panel">
        <div className="section-heading">
          <h2>{selectedMeta.name} run history</h2>
          <span className="muted">{filtered.length} matching run{filtered.length === 1 ? '' : 's'}</span>
        </div>
        {filtered.length > 0 ? (
          <div className="progress-table-wrap" tabIndex={0} role="region" aria-label="Scrollable tile run history">
            <table className="progress-table">
              <caption className="sr-only">
                Saved {selectedMeta.name} runs, newest first. Personal bests are marked.
              </caption>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Score</th>
                  <th scope="col">Ended by</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((run) => {
                  const validTime = Number.isFinite(Date.parse(run.completedAt));
                  return (
                    <tr key={run.id} className={run.id === best?.id ? 'progress-best-row' : undefined}>
                      <td>
                        <time dateTime={validTime ? run.completedAt : undefined}>
                          <span>{formatDateSafe(dateFormat, run.completedAt)}</span>
                          <small className="muted">{formatDateSafe(timeFormat, run.completedAt)}</small>
                        </time>
                      </td>
                      <td>
                        <span className="mono progress-score">{tileDisplayScore(run)}</span>
                        {run.id === best?.id && (
                          <span className="progress-best-badge">
                            <Trophy size={12} aria-hidden="true" /> Best
                          </span>
                        )}
                      </td>
                      <td>{TILE_END_LABELS[run.reason]}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="progress-history-empty muted">No saved runs for {selectedMeta.name} yet.</p>
        )}
        <p className="progress-storage-note muted">
          <Database size={14} aria-hidden="true" />
          Stored locally: your latest 60 tile runs, plus all-time bests for each mode. Older bests remain in history.
        </p>
      </div>
    </>
  );
}

export default function ProgressView({
  sessions,
  tileRuns,
  onReset,
  onResetTiles,
  onPractice,
}: ProgressViewProps) {
  const [activeTab, setActiveTab] = useState<HubTab>(() =>
    sessions.length === 0 && tileRuns.length > 0 ? 'tiles' : 'cursor',
  );
  const [resetTarget, setResetTarget] = useState<ResetTarget>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const cursorTabRef = useRef<HTMLButtonElement>(null);
  const tilesTabRef = useRef<HTMLButtonElement>(null);
  const prevCursorCountRef = useRef(sessions.length);
  const prevTileCountRef = useRef(tileRuns.length);
  const dialogTitle = useId();
  const dialogDescription = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (resetTarget !== null) {
      if (!dialog.open) dialog.showModal();
      cancelRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [resetTarget]);

  useEffect(() => {
    const cursorCleared = prevCursorCountRef.current > 0 && sessions.length === 0;
    const tilesCleared = prevTileCountRef.current > 0 && tileRuns.length === 0;
    if (cursorCleared || tilesCleared) {
      headingRef.current?.focus();
    }
    prevCursorCountRef.current = sessions.length;
    prevTileCountRef.current = tileRuns.length;
  }, [sessions.length, tileRuns.length]);

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next: HubTab = activeTab === 'cursor' ? 'tiles' : 'cursor';
      setActiveTab(next);
      (next === 'cursor' ? cursorTabRef.current : tilesTabRef.current)?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveTab('cursor');
      cursorTabRef.current?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveTab('tiles');
      tilesTabRef.current?.focus();
    }
  };

  const exportCursorJson = () => {
    downloadJson(`warmup-progress-${new Date().toISOString().slice(0, 10)}.json`, {
      exportedAt: new Date().toISOString(),
      sessions,
    });
  };

  const exportTileJson = () => {
    downloadJson('warmup-tile-progress.json', {
      exportedAt: new Date().toISOString(),
      tileRuns,
    });
  };

  const confirmClear = () => {
    const target = resetTarget;
    setResetTarget(null);
    if (target === 'cursor') onReset();
    else if (target === 'tiles') onResetTiles();
  };

  const isCursorTab = activeTab === 'cursor';
  const showHeaderActions = isCursorTab ? sessions.length > 0 : tileRuns.length > 0;

  return (
    <section className="progress-view" aria-labelledby="progress-heading">
      <div className="section-heading progress-heading">
        <div>
          <h1 id="progress-heading" ref={headingRef} tabIndex={-1}>Progress</h1>
          <p className="muted">Saved scores and run history across all five drills.</p>
        </div>
        {showHeaderActions && (
          <div className="progress-actions">
            <button
              className="btn btn-secondary"
              type="button"
              onClick={isCursorTab ? exportCursorJson : exportTileJson}
            >
              <Download size={16} aria-hidden="true" /> Export JSON
            </button>
            <button
              className="btn btn-secondary progress-reset"
              type="button"
              onClick={() => setResetTarget(isCursorTab ? 'cursor' : 'tiles')}
            >
              <Trash2 size={16} aria-hidden="true" />
              {isCursorTab ? 'Clear cursor history' : 'Clear tile history'}
            </button>
          </div>
        )}
      </div>

      <div className="progress-hub-tabs" role="tablist" aria-label="Progress categories">
        <button
          ref={cursorTabRef}
          id="tab-cursor"
          type="button"
          role="tab"
          aria-selected={isCursorTab}
          aria-controls="panel-cursor"
          tabIndex={isCursorTab ? 0 : -1}
          className={`progress-hub-tab${isCursorTab ? ' selected' : ''}`}
          onClick={() => setActiveTab('cursor')}
          onKeyDown={handleTabKeyDown}
        >
          <MousePointer2 size={15} aria-hidden="true" /> Cursor drills
          <span className="progress-tab-count">{sessions.length}</span>
        </button>
        <button
          ref={tilesTabRef}
          id="tab-tiles"
          type="button"
          role="tab"
          aria-selected={!isCursorTab}
          aria-controls="panel-tiles"
          tabIndex={!isCursorTab ? 0 : -1}
          className={`progress-hub-tab${!isCursorTab ? ' selected' : ''}`}
          onClick={() => setActiveTab('tiles')}
          onKeyDown={handleTabKeyDown}
        >
          <Grid2X2 size={15} aria-hidden="true" /> Don’t tap
          <span className="progress-tab-count">{tileRuns.length}</span>
        </button>
      </div>

      <div
        id="panel-cursor"
        role="tabpanel"
        aria-labelledby="tab-cursor"
        hidden={!isCursorTab}
      >
        <CursorProgressPanel sessions={sessions} onPractice={onPractice} />
      </div>

      <div
        id="panel-tiles"
        role="tabpanel"
        aria-labelledby="tab-tiles"
        hidden={isCursorTab}
      >
        <TileProgressPanel tileRuns={tileRuns} onPractice={onPractice} />
      </div>

      <dialog
        ref={dialogRef}
        className="progress-reset-dialog"
        aria-labelledby={dialogTitle}
        aria-describedby={dialogDescription}
        onCancel={() => setResetTarget(null)}
        onClose={() => setResetTarget(null)}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const clickedOutside =
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom;
          if (event.target === event.currentTarget && clickedOutside) {
            setResetTarget(null);
          }
        }}
      >
        <button
          type="button"
          className="progress-dialog-close"
          aria-label="Cancel clearing history"
          onClick={() => setResetTarget(null)}
        >
          <X size={20} aria-hidden="true" />
        </button>
        <div className="progress-dialog-icon"><Trash2 size={26} aria-hidden="true" /></div>
        <h2 id={dialogTitle}>
          {resetTarget === 'tiles' ? 'Clear tile history?' : 'Clear cursor history?'}
        </h2>
        <p id={dialogDescription} className="muted">
          {resetTarget === 'tiles'
            ? 'This removes saved Don’t tap runs and their personal bests from this device. It cannot be undone. Cursor drill scores and practice settings will stay the same.'
            : 'This removes saved cursor sessions and their personal bests from this device. It cannot be undone. Tile scores and practice settings will stay the same.'}
        </p>
        <div className="progress-dialog-actions">
          <button ref={cancelRef} className="btn btn-secondary" type="button" onClick={() => setResetTarget(null)}>
            Cancel
          </button>
          <button className="btn btn-danger" type="button" onClick={confirmClear}>
            <Trash2 size={16} aria-hidden="true" />
            {resetTarget === 'tiles' ? 'Clear tile history' : 'Clear cursor history'}
          </button>
        </div>
      </dialog>
    </section>
  );
}
