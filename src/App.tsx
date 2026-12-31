import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clock3,
  Flame,
  Focus,
  Grid2X2,
  Maximize2,
  Minimize2,
  MousePointer2,
  Pause,
  Play,
  RotateCcw,
  Target,
  TrendingUp,
  X,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { PracticeEngine } from './engine';
import ProgressView from './ProgressView';
import TilePractice from './TilePractice';
import {
  clearSessions,
  formatAccuracy,
  getBest,
  isLowerBetter,
  loadSettings,
  metricName,
  readSessions,
  saveSession,
  saveSettings,
  scoreLabel,
  scoreValue,
} from './progress';
import { clearTileRuns, readTileRuns, saveTileRun } from './tileProgress';
import { DEFAULT_SETTINGS, MODES, ROUTINE } from './types';
import type { Mode, RunConfig, SessionResult, Settings, Snapshot, Speed, TargetSize } from './types';
import type { TileRun } from './tileTypes';

const icons: Record<Mode, LucideIcon> = {
  reaction: Zap,
  target: Target,
  flick: MousePointer2,
  tracking: Focus,
};

type NavItem =
  | { kind: 'mode'; id: Mode; label: string; title: string; hotkey: string; icon: LucideIcon }
  | { kind: 'tile'; id: 'tile'; label: string; title: string; hotkey: string; icon: LucideIcon };

const HEADER_NAV_ITEMS: readonly NavItem[] = [
  { kind: 'mode', id: 'reaction', label: 'Reaction', title: 'Reaction test (1)', hotkey: '1', icon: Zap },
  { kind: 'tile', id: 'tile', label: 'Don’t tap', title: 'Don’t tap (2)', hotkey: '2', icon: Grid2X2 },
  { kind: 'mode', id: 'flick', label: 'Flicks', title: 'Flick practice (3)', hotkey: '3', icon: MousePointer2 },
  { kind: 'mode', id: 'tracking', label: 'Tracking', title: 'Tracking practice (4)', hotkey: '4', icon: Focus },
  { kind: 'mode', id: 'target', label: 'Targets', title: 'Target practice (5)', hotkey: '5', icon: Target },
];

const HERO_LEADS: Record<Mode, string> = {
  reaction: 'Wait for red, then click anywhere. Five rounds.',
  flick: 'Click alternating targets side to side. Misses keep the target.',
  tracking: 'Keep your cursor inside the moving target. No clicks needed.',
  target: 'Hit each new target as it appears. Off-target clicks miss.',
};

const SUMMARY_HOW_TO: Record<Exclude<Mode, 'reaction'>, { body: string; note: string }> = {
  flick: {
    body: 'Click alternating targets on opposite sides. Score is average time from spawn to hit.',
    note: 'Off-target clicks count as misses.',
  },
  tracking: {
    body: 'Follow the moving target with your cursor. Score is percentage of active time inside.',
    note: 'Needs a mouse or trackpad.',
  },
  target: {
    body: 'Click each new target as it appears. Score is hits per second of active time.',
    note: 'Off-target clicks count as misses.',
  },
};

const DURATION_OPTIONS: readonly (30 | 60)[] = [30, 60];
const SIZE_OPTIONS: readonly { value: TargetSize; label: string; title: string }[] = [
  { value: 'easy', label: 'Easy', title: 'Easy — 76 px' },
  { value: 'medium', label: 'Med', title: 'Medium — 52 px' },
  { value: 'hard', label: 'Hard', title: 'Hard — 32 px' },
];
const SPEED_OPTIONS: readonly { value: Speed; label: string }[] = [
  { value: 'slow', label: 'Slow' },
  { value: 'steady', label: 'Steady' },
  { value: 'fast', label: 'Fast' },
];

const SIZE_SUBTITLE: Record<TargetSize, string> = { easy: 'Easy', medium: 'Med', hard: 'Hard' };
const SPEED_SUBTITLE: Record<Speed, string> = { slow: 'Slow', steady: 'Steady', fast: 'Fast' };

const TOTAL_WARMUP_SECONDS = ROUTINE.reduce((sum, step) => sum + step.duration, 0);
const ROUTINE_TOOLTIP = '30s reaction, 60s targets, 30s flicks, 60s tracking. Medium targets and steady tracking. Countdowns add about 12 seconds.';
const REACTION_ATTEMPT_COUNT = 5;

const emptySnapshot: Snapshot = {
  phase: 'countdown',
  countdown: 3,
  elapsedMs: 0,
  remainingMs: 30000,
  hits: 0,
  misses: 0,
  reactionTimes: [],
  reactionState: 'waiting',
  trackingPercent: 0,
  averageHitMs: 0,
};

const formatTime = (seconds: number): string => {
  const total = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

const formatHitsAccuracy = (hits: number, misses: number): string => {
  const total = hits + misses;
  return total > 0 ? formatAccuracy(hits / total * 100) : '—';
};

type PendingLeave =
  | { type: 'mode'; mode: Mode }
  | { type: 'tile' }
  | { type: 'progress' }
  | { type: 'home' };

type PbDelta = { label: string; tone: 'better' | 'slower' | 'tied' };

function computePbDelta(result: SessionResult, previousBest: SessionResult | undefined): PbDelta | null {
  if (!previousBest) return null;
  const current = scoreValue(result);
  const prev = scoreValue(previousBest);
  if (current === null || prev === null) return null;

  if (result.mode === 'reaction' || result.mode === 'flick') {
    const diff = Math.round(current - prev);
    if (diff < 0) return { label: `${Math.abs(diff)} ms faster than PB`, tone: 'better' };
    if (diff > 0) return { label: `+${diff} ms vs PB`, tone: 'slower' };
    return { label: 'Tied PB', tone: 'tied' };
  }

  if (result.mode === 'target') {
    const diff = current - prev;
    if (diff > 0.005) return { label: `+${diff.toFixed(2)} hits/s vs PB`, tone: 'better' };
    if (diff < -0.005) return { label: `${diff.toFixed(2)} hits/s vs PB`, tone: 'slower' };
    return { label: 'Tied PB', tone: 'tied' };
  }

  const diff = current - prev;
  if (diff > 0.05) return { label: `+${diff.toFixed(1)}% vs PB`, tone: 'better' };
  if (diff < -0.05) return { label: `${diff.toFixed(1)}% vs PB`, tone: 'slower' };
  return { label: 'Tied PB', tone: 'tied' };
}

function DrillPreview({ mode }: { mode: Mode }) {
  return (
    <svg className="drill-preview" width="280" height="160" viewBox="0 0 280 160" fill="none" aria-hidden="true">
      {mode === 'target' ? (
        <>
          <path className="preview-guide" d="M140 16v26m0 76v26M74 80h26m80 0h26" />
          <circle className="preview-target-outline" cx="140" cy="80" r="42" />
          <circle className="preview-target" cx="140" cy="80" r="24" />
          <path d="M140 71v18m-9-9h18" stroke="currentColor" strokeWidth="1.75" />
        </>
      ) : mode === 'flick' ? (
        <>
          <path className="preview-guide" d="M80 104 198 56m-10-4 10 4-4 10" strokeDasharray="5 6" />
          <circle className="preview-target-outline" cx="52" cy="112" r="24" />
          <circle className="preview-target" cx="228" cy="48" r="24" />
        </>
      ) : (
        <>
          <path className="preview-guide" d="M26 118C78 8 184 152 254 40" strokeDasharray="5 6" />
          <circle className="preview-target-outline" cx="138" cy="80" r="32" />
          <circle className="preview-target" cx="138" cy="80" r="20" />
          <path d="m130 69 9 23 3.5-9.5L152 78Z" fill="#121820" stroke="#ffffff" strokeWidth="1.5" strokeLinejoin="round" />
        </>
      )}
    </svg>
  );
}

function ResultCard({ result, sessions }: { result: SessionResult; sessions: SessionResult[] }) {
  const previousSessions = sessions.filter((s) => s.id !== result.id);
  const previousBest = getBest(previousSessions, result);
  const currentScore = scoreValue(result);
  const previousScore = previousBest ? scoreValue(previousBest) : null;
  const isNewBest =
    currentScore !== null &&
    (previousScore === null ||
      (isLowerBetter(result.mode) ? currentScore < previousScore : currentScore > previousScore));
  const pbDelta = computePbDelta(result, previousBest);
  const fastestReaction = result.reactionTimes.length ? Math.min(...result.reactionTimes) : null;
  const fastestIndex = fastestReaction !== null ? result.reactionTimes.indexOf(fastestReaction) : -1;
  const Icon = icons[result.mode];
  const modeMeta = MODES.find((m) => m.id === result.mode) ?? MODES[0];

  return (
    <div className="result-card">
      <div className="result-title">
        <span className="result-icon" aria-hidden="true">
          <Icon size={20} aria-hidden="true" />
        </span>
        <h3>{modeMeta.name}</h3>
        {isNewBest && (
          <span className="record-badge">
            <TrendingUp size={13} aria-hidden="true" /> Personal best
          </span>
        )}
      </div>
      <div className="result-primary">
        <strong>{scoreLabel(result)}</strong>
        <span>{metricName(result.mode)}</span>
        {pbDelta && (
          <span className={`pb-delta pb-delta--${pbDelta.tone}`}>
            {pbDelta.label}
          </span>
        )}
      </div>
      <div className="result-details">
        {result.mode === 'reaction' ? (
          <>
            <span>Best attempt <b>{fastestReaction !== null ? `${Math.round(fastestReaction)} ms` : '—'}</b></span>
            <span>Early clicks <b>{result.premature}</b></span>
          </>
        ) : result.mode === 'tracking' ? (
          <>
            <span>Time on target <b>{(result.trackingMs / 1000).toFixed(1)}s</b></span>
            <span>Active time <b>{(result.activeMs / 1000).toFixed(1)}s</b></span>
          </>
        ) : (
          <>
            <span>Hits / misses <b>{result.hits} / {result.misses}</b></span>
            <span>Accuracy <b>{formatHitsAccuracy(result.hits, result.misses)}</b></span>
          </>
        )}
      </div>
      {result.mode === 'reaction' && (
        <div className="attempt-results" aria-label="Reaction attempts">
          {result.reactionTimes.map((time, i) => (
            <span
              key={`${result.id}-attempt-${i + 1}-${time}`}
              className={i === fastestIndex ? 'is-fastest' : undefined}
            >
              <small>{i + 1}</small>
              {Math.round(time)}
              <em>ms</em>
            </span>
          ))}
          {!result.reactionTimes.length && <p className="muted">No valid attempts this session.</p>}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<'practice' | 'progress'>('practice');
  const [mode, setMode] = useState<Mode>('reaction');
  const [tileSelected, setTileSelected] = useState(false);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [sessions, setSessions] = useState<SessionResult[]>(readSessions);
  const [tileRuns, setTileRuns] = useState<TileRun[]>(readTileRuns);
  const [storageError, setStorageError] = useState(false);
  const [tileStorageError, setTileStorageError] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState('');
  const [run, setRun] = useState<{ config: RunConfig; step: number; key: number } | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>(emptySnapshot);
  const [results, setResults] = useState<SessionResult[]>([]);
  const [finished, setFinished] = useState(false);
  const [wasGuided, setWasGuided] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<PendingLeave | null>(null);
  const [isCoarsePointer, setIsCoarsePointer] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false,
  );

  const arenaRef = useRef<HTMLDivElement>(null);
  const practiceRef = useRef<HTMLElement>(null);
  const engineRef = useRef<PracticeEngine | null>(null);
  const phaseRef = useRef<Snapshot['phase']>(emptySnapshot.phase);
  const elapsedMsRef = useRef(0);
  const serial = useRef(0);
  const resumeBtnRef = useRef<HTMLButtonElement>(null);
  const startBtnRef = useRef<HTMLButtonElement>(null);
  const resultsHeadingRef = useRef<HTMLHeadingElement>(null);
  const shouldFocusStartRef = useRef(false);
  const leaveDialogRef = useRef<HTMLDialogElement>(null);
  const stayBtnRef = useRef<HTMLButtonElement>(null);
  const leaveTitleId = useId();
  const leaveDescId = useId();

  const activeMode = run?.config.mode ?? mode;
  const selected = MODES.find((m) => m.id === activeMode) ?? MODES[0];
  const currentConfig: RunConfig = run?.config ?? { mode, settings, reactionStyle: 'rounds', guided: false };
  const personalBest = getBest(sessions, currentConfig);

  const handleSnapshot = useCallback((next: Snapshot) => {
    phaseRef.current = next.phase;
    elapsedMsRef.current = next.elapsedMs;
    setSnapshot(next);
  }, []);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((previous) => {
      const next = { ...previous, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const start = useCallback((guided: boolean) => {
    setFullscreenError('');
    setView('practice');
    setTileSelected(false);
    setResults([]);
    setFinished(false);
    setWasGuided(guided);
    phaseRef.current = 'countdown';
    elapsedMsRef.current = 0;
    setSnapshot({
      ...emptySnapshot,
      remainingMs: (guided ? ROUTINE[0].duration : settings.duration) * 1000,
    });
    const config: RunConfig = guided
      ? { mode: ROUTINE[0].mode, settings: { ...DEFAULT_SETTINGS, duration: ROUTINE[0].duration }, reactionStyle: 'timed', guided: true }
      : { mode, settings: { ...settings }, reactionStyle: 'rounds', guided: false };
    setRun({ config, step: 0, key: ++serial.current });
  }, [mode, settings]);

  const exit = useCallback((focusStart = true) => {
    setFullscreenError('');
    if (focusStart) shouldFocusStartRef.current = true;
    elapsedMsRef.current = 0;
    setRun(null);
    setFinished(false);
    setResults([]);
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() =>
        setFullscreenError('Use your browser’s fullscreen control to return to mode selection.'),
      );
    }
  }, []);

  const onComplete = useCallback((result: SessionResult) => {
    if (!saveSession(result)) setStorageError(true);
    setSessions((previous) => {
      const saved = readSessions();
      return saved.some((s) => s.id === result.id) ? saved : [...previous, result];
    });
    setResults((previous) => [...previous, result]);
    if (run?.config.guided && run.step < ROUTINE.length - 1) {
      const step = run.step + 1;
      const next = ROUTINE[step];
      phaseRef.current = 'countdown';
      elapsedMsRef.current = 0;
      setSnapshot({ ...emptySnapshot, remainingMs: next.duration * 1000 });
      setRun({
        config: { ...run.config, mode: next.mode, settings: { ...run.config.settings, duration: next.duration } },
        step,
        key: ++serial.current,
      });
    } else {
      phaseRef.current = 'completed';
      elapsedMsRef.current = 0;
      setRun(null);
      setFinished(true);
    }
  }, [run]);

  const onTileComplete = useCallback((result: TileRun) => {
    if (!saveTileRun(result)) setTileStorageError(true);
    setTileRuns((previous) => [result, ...previous]);
  }, []);

  const applyLeave = useCallback((action: PendingLeave) => {
    switch (action.type) {
      case 'mode':
        exit(false);
        setFullscreenError('');
        setView('practice');
        setTileSelected(false);
        setMode(action.mode);
        break;
      case 'tile':
        exit(false);
        setFullscreenError('');
        setView('practice');
        setTileSelected(true);
        break;
      case 'progress':
        exit(false);
        setView('progress');
        break;
      case 'home':
        exit(false);
        setTileSelected(false);
        setView('practice');
        break;
    }
  }, [exit]);

  const requestLeave = useCallback((action: PendingLeave) => {
    if (run && phaseRef.current !== 'completed' && elapsedMsRef.current > 0) {
      engineRef.current?.pause();
      setPendingLeave(action);
      return;
    }
    applyLeave(action);
  }, [run, applyLeave]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(pointer: coarse)');
    const onChange = () => setIsCoarsePointer(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!run || !arenaRef.current) return;
    const engine = new PracticeEngine(arenaRef.current, run.config, {
      onUpdate: handleSnapshot,
      onComplete,
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [run, handleSnapshot, onComplete]);

  useEffect(() => {
    if (!run) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (leaveDialogRef.current?.open) return;
      event.preventDefault();
      if (phaseRef.current === 'paused') {
        engineRef.current?.resume();
      } else {
        engineRef.current?.pause();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [run]);

  useEffect(() => {
    if (view !== 'practice' || tileSelected || run || pendingLeave) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (leaveDialogRef.current?.open) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (/^(INPUT|SELECT|TEXTAREA|BUTTON|A|SUMMARY|DIALOG)$/.test(target.tagName)) return;
        if (target.isContentEditable || target.closest('dialog')) return;
      }

      if (event.key >= '1' && event.key <= '5') {
        const item = HEADER_NAV_ITEMS[Number(event.key) - 1];
        if (!item) return;
        event.preventDefault();
        if (item.kind === 'tile') {
          applyLeave({ type: 'tile' });
        } else {
          applyLeave({ type: 'mode', mode: item.id });
        }
        return;
      }

      if (event.code === 'Space' || event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        start(finished ? wasGuided : false);
        return;
      }

      if (event.key === 'w' || event.key === 'W') {
        event.preventDefault();
        start(true);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [view, tileSelected, run, pendingLeave, finished, wasGuided, applyLeave, start]);

  useEffect(() => {
    const changed = () =>
      setFullscreen(document.fullscreenElement !== null && document.fullscreenElement === practiceRef.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  useEffect(() => {
    if (run && snapshot.phase === 'paused' && !pendingLeave) {
      resumeBtnRef.current?.focus();
    }
  }, [run, snapshot.phase, pendingLeave]);

  useEffect(() => {
    if (finished) {
      resultsHeadingRef.current?.focus();
    }
  }, [finished]);

  useEffect(() => {
    if (!run && !finished && !tileSelected && view === 'practice' && shouldFocusStartRef.current) {
      shouldFocusStartRef.current = false;
      startBtnRef.current?.focus();
    }
  }, [run, finished, tileSelected, view]);

  useEffect(() => {
    const dialog = leaveDialogRef.current;
    if (!dialog) return;
    if (pendingLeave) {
      if (!dialog.open) dialog.showModal();
      stayBtnRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [pendingLeave]);

  const toggleFullscreen = async () => {
    setFullscreenError('');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (practiceRef.current?.requestFullscreen) await practiceRef.current.requestFullscreen();
      else setFullscreenError('Fullscreen is not supported by this browser.');
    } catch {
      setFullscreenError('Fullscreen is unavailable. You can still practice in this window.');
    }
  };

  const restart = () => start(run?.config.guided ?? wasGuided);

  const handleStageExitClick = () => {
    if (snapshot.elapsedMs > 0) {
      requestLeave({ type: 'home' });
    } else {
      exit();
    }
  };

  const handleArenaClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (run || finished || mode !== 'reaction') return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, summary, dialog')) return;
    start(false);
  };

  const completedSeconds = run?.config.guided
    ? ROUTINE.slice(0, run.step).reduce((sum, step) => sum + step.duration, 0)
    : 0;
  const guideProgress = run?.config.guided
    ? Math.min(100, (completedSeconds + snapshot.elapsedMs / 1000) / TOTAL_WARMUP_SECONDS * 100)
    : finished && wasGuided
      ? 100
      : 0;

  const isSoloReactionRun = Boolean(run && activeMode === 'reaction' && run.config.reactionStyle === 'rounds');
  const fastestLiveReaction = snapshot.reactionTimes.length > 0 ? Math.min(...snapshot.reactionTimes) : null;
  const fastestLiveIndex = fastestLiveReaction !== null ? snapshot.reactionTimes.indexOf(fastestLiveReaction) : -1;

  const pbSubtitle = activeMode === 'reaction'
    ? '5 valid attempts · Median ms'
    : activeMode === 'tracking'
      ? `${settings.duration}s · ${SIZE_SUBTITLE[settings.size]} · ${SPEED_SUBTITLE[settings.speed]}`
      : `${settings.duration}s · ${SIZE_SUBTITLE[settings.size]} targets`;

  return (
    <div className={`app-shell${run ? ' is-practicing' : ''}`}>
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <header className="site-header">
        <div className="header-inner">
          <button
            type="button"
            className="brand"
            onClick={() => requestLeave({ type: 'home' })}
            aria-label="Warmup home"
          >
            <span className="brand-mark" aria-hidden="true">w<span className="brand-spark" /></span>
            <span>warmup<span className="brand-dot">.</span></span>
          </button>

          <nav className="mode-nav-track" aria-label="Practice modes">
            {HEADER_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isSelected = view === 'practice' && (
                item.kind === 'tile'
                  ? tileSelected
                  : !tileSelected && activeMode === item.id
              );
              return (
                <button
                  type="button"
                  key={item.id}
                  className={`mode-pill${isSelected ? ' selected' : ''}`}
                  aria-pressed={isSelected}
                  title={item.title}
                  onClick={() =>
                    item.kind === 'tile'
                      ? requestLeave({ type: 'tile' })
                      : requestLeave({ type: 'mode', mode: item.id })
                  }
                >
                  <Icon size={15} strokeWidth={1.85} aria-hidden="true" />
                  {item.id === 'reaction' && isSelected && (
                    <span className="active-gdot" aria-hidden="true" />
                  )}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="header-actions">
            <button
              type="button"
              className="routine-pill"
              onClick={() => start(true)}
              title={ROUTINE_TOOLTIP}
            >
              <Clock3 size={14} aria-hidden="true" />
              <span>3-min warmup</span>
            </button>
            <button
              type="button"
              className={`progress-nav-btn${view === 'progress' ? ' active' : ''}`}
              aria-current={view === 'progress' ? 'page' : undefined}
              onClick={() => requestLeave({ type: 'progress' })}
            >
              <TrendingUp size={15} aria-hidden="true" />
              <span>Progress</span>
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" className="workspace" tabIndex={-1}>
        {view === 'progress' ? (
          <ProgressView
            sessions={sessions}
            tileRuns={tileRuns}
            onPractice={() => setView('practice')}
            onReset={() => {
              if (clearSessions()) {
                setSessions([]);
                setStorageError(false);
              } else {
                setStorageError(true);
              }
            }}
            onResetTiles={() => {
              if (clearTileRuns()) {
                setTileRuns([]);
                setTileStorageError(false);
              } else {
                setTileStorageError(true);
              }
            }}
          />
        ) : tileSelected ? (
          <TilePractice
            runs={tileRuns}
            storageError={tileStorageError}
            onSave={onTileComplete}
            onOpenProgress={() => requestLeave({ type: 'progress' })}
          />
        ) : (
          <>
            <section
              className={`practice-card stage-band stage-band--${activeMode}${run ? ' is-practicing' : ''}${finished ? ' is-finished-band' : ''}`}
              ref={practiceRef}
              aria-label="Practice station"
            >
              <div className="stage-bar">
                <div className="stage-bar-left">
                  {!run && !finished && mode === 'reaction' && (
                    <span className="stage-meta-pill">5 valid attempts · Median ms</span>
                  )}

                  {!run && !finished && mode !== 'reaction' && (
                    <div className="stage-pills" role="group" aria-label="Drill settings">
                      <div className="stage-pill-group" role="group" aria-label="Duration">
                        {DURATION_OPTIONS.map((duration) => (
                          <button
                            type="button"
                            key={duration}
                            className={`stage-pill${settings.duration === duration ? ' active' : ''}`}
                            aria-pressed={settings.duration === duration}
                            onClick={() => updateSettings({ duration })}
                          >
                            {duration}s
                          </button>
                        ))}
                      </div>
                      <div className="stage-pill-group" role="group" aria-label="Target size">
                        {SIZE_OPTIONS.map((option) => (
                          <button
                            type="button"
                            key={option.value}
                            className={`stage-pill${settings.size === option.value ? ' active' : ''}`}
                            aria-pressed={settings.size === option.value}
                            title={option.title}
                            onClick={() => updateSettings({ size: option.value })}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                      {mode === 'tracking' && (
                        <div className="stage-pill-group" role="group" aria-label="Movement speed">
                          {SPEED_OPTIONS.map((option) => (
                            <button
                              type="button"
                              key={option.value}
                              className={`stage-pill${settings.speed === option.value ? ' active' : ''}`}
                              aria-pressed={settings.speed === option.value}
                              onClick={() => updateSettings({ speed: option.value })}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {run && run.config.guided && (
                    <div className="guide-strip">
                      <span className="guide-label">
                        <Flame size={14} aria-hidden="true" /> 3-min warmup
                      </span>
                      <div className="guide-steps">
                        {ROUTINE.map((step, index) => {
                          const isDone = index < run.step;
                          const isCurrent = index === run.step;
                          const stepMeta = MODES.find((m) => m.id === step.mode) ?? MODES[0];
                          return (
                            <span
                              key={step.mode}
                              className={isDone ? 'done' : isCurrent ? 'current' : ''}
                              aria-current={isCurrent ? 'step' : undefined}
                            >
                              {isDone ? (
                                <Check size={12} aria-hidden="true" />
                              ) : (
                                <span className="step-number">{index + 1}</span>
                              )}
                              <b>{stepMeta.short}</b>
                              {isDone && <span className="sr-only"> (completed)</span>}
                            </span>
                          );
                        })}
                      </div>
                      <span className="mono guide-pct">{Math.round(guideProgress)}%</span>
                    </div>
                  )}

                  {run && (!run.config.guided || snapshot.phase === 'paused') && (
                    <span className="session-state">
                      <span
                        className={snapshot.phase === 'paused' ? 'state-dot paused' : 'state-dot'}
                        aria-hidden="true"
                      />
                      {snapshot.phase === 'paused' ? 'Paused' : snapshot.phase === 'countdown' ? 'Getting ready' : 'In practice'}
                    </span>
                  )}

                  {finished && (
                    <span className="stage-meta-pill">
                      {wasGuided ? 'Warmup complete' : 'Session complete'}
                    </span>
                  )}
                </div>

                <div className="arena-actions">
                  {run && (
                    <>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={() => {
                          if (snapshot.phase === 'paused') engineRef.current?.resume();
                          else engineRef.current?.pause();
                        }}
                        aria-label={snapshot.phase === 'paused' ? 'Resume practice' : 'Pause practice'}
                        title={snapshot.phase === 'paused' ? 'Resume (Esc)' : 'Pause (Esc)'}
                      >
                        {snapshot.phase === 'paused' ? (
                          <Play size={18} aria-hidden="true" />
                        ) : (
                          <Pause size={18} aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={restart}
                        aria-label="Restart session"
                        title="Restart"
                      >
                        <RotateCcw size={18} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={handleStageExitClick}
                        aria-label="Exit practice"
                        title="Exit"
                      >
                        <X size={18} aria-hidden="true" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="icon-button fullscreen-button"
                    onClick={toggleFullscreen}
                    aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                    title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                  >
                    {fullscreen ? (
                      <Minimize2 size={18} aria-hidden="true" />
                    ) : (
                      <Maximize2 size={18} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {run && activeMode === 'tracking' && isCoarsePointer && (
                <div className="session-format" role="note">
                  <span className="setup-values">Tracking needs a mouse or trackpad cursor — touch input is not tracked in this drill.</span>
                </div>
              )}

              {run && <h1 className="sr-only">{selected.name}</h1>}

              {finished && (
                <div className="results-panel">
                  <div className="results-heading">
                    <span className="completion-check" aria-hidden="true">
                      <Check size={24} aria-hidden="true" />
                    </span>
                    <div>
                      <h1 ref={resultsHeadingRef} tabIndex={-1}>
                        {wasGuided ? 'Warmup results' : 'Session results'}
                      </h1>
                      <p>
                        {wasGuided
                          ? 'All four drills completed. Scores are below.'
                          : 'Compare your score with earlier sessions in Progress.'}
                      </p>
                    </div>
                  </div>
                  <div className={`results-grid${wasGuided ? ' combined' : ''}`}>
                    {results.map((result) => (
                      <ResultCard key={result.id} result={result} sessions={sessions} />
                    ))}
                  </div>
                  <div className="results-actions">
                    <button type="button" className="btn btn-primary" onClick={() => start(wasGuided)}>
                      <RotateCcw size={16} aria-hidden="true" /> {wasGuided ? 'Repeat warmup' : 'Repeat session'}
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => exit()}>
                      Choose a drill
                    </button>
                  </div>
                  <p className="saved-note">
                    {storageError ? 'Available this visit. Browser storage is unavailable.' : 'Saved on this device.'}
                  </p>
                </div>
              )}

              <div
                className={`arena${run ? ' is-active' : ''}${finished ? ' is-finished' : ''}`}
                ref={arenaRef}
                role="region"
                aria-label={`${activeMode} practice area`}
                aria-hidden={finished ? 'true' : undefined}
                onClick={handleArenaClick}
              >
                {!run && !finished && mode === 'reaction' && (
                  <div className="idle-hero idle-hero--reaction">
                    <div className="stage-rings" aria-hidden="true">
                      <span />
                      <span />
                      <span />
                    </div>
                    <div className="hero-orb" aria-hidden="true">
                      <Zap size={50} fill="#ffffff" aria-hidden="true" />
                    </div>
                    <h1>Reaction test</h1>
                    <p className="hero-lead">{HERO_LEADS.reaction}</p>
                    <button
                      ref={startBtnRef}
                      type="button"
                      className="hero-start-btn"
                      onClick={() => start(false)}
                    >
                      <Play size={16} fill="currentColor" aria-hidden="true" /> Start
                    </button>
                    <span className="hero-stage-hint">
                      or click anywhere on the green stage · <kbd>Space</kbd>
                    </span>
                  </div>
                )}

                {!run && !finished && mode !== 'reaction' && (
                  <div className="idle-hero">
                    <div className="idle-visual" aria-hidden="true">
                      <DrillPreview mode={mode} />
                    </div>
                    <h1>{selected.name}</h1>
                    <p className="hero-lead">{HERO_LEADS[mode]}</p>
                    {mode === 'tracking' && isCoarsePointer && (
                      <div className="session-format" role="note">
                        <span className="setup-values">Tracking needs a mouse or trackpad cursor — touch input is not tracked in this drill.</span>
                      </div>
                    )}
                    <button
                      ref={startBtnRef}
                      type="button"
                      className="btn btn-primary hero-start-btn"
                      onClick={() => start(false)}
                    >
                      <Play size={16} fill="currentColor" aria-hidden="true" /> Start
                    </button>
                    <span className="hero-stage-hint">
                      Press <kbd>Space</kbd> to start
                    </span>
                  </div>
                )}

                {run && snapshot.phase === 'countdown' && (
                  <div className="arena-overlay countdown-overlay" role="status" aria-live="polite">
                    <div className="eyebrow">
                      {run.config.guided ? `Exercise ${run.step + 1} of ${ROUTINE.length}` : 'Starting in'}
                    </div>
                    <strong className="countdown-number">{snapshot.countdown}</strong>
                    <h3>{selected.name}</h3>
                    <p>
                      {activeMode === 'reaction'
                        ? 'Wait for red, then click anywhere.'
                        : activeMode === 'tracking'
                          ? 'Keep your cursor inside the moving target.'
                          : 'Hit the targets. Off-target clicks count as misses.'}
                    </p>
                  </div>
                )}

                {run && snapshot.phase === 'paused' && (
                  <div
                    className="arena-overlay pause-overlay"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="pause-heading"
                  >
                    <span className="pause-symbol" aria-hidden="true">
                      <Pause size={26} aria-hidden="true" />
                    </span>
                    <h3 id="pause-heading">Session paused</h3>
                    <p>Resume with your current time and score, or restart.</p>
                    <button
                      ref={resumeBtnRef}
                      type="button"
                      className="btn btn-primary"
                      onClick={() => engineRef.current?.resume()}
                    >
                      <Play size={16} aria-hidden="true" /> Resume session
                    </button>
                    <div className="pause-actions">
                      <button type="button" onClick={restart}>
                        <RotateCcw size={14} aria-hidden="true" /> Restart
                      </button>
                      <button type="button" onClick={() => exit()}>
                        <ArrowLeft size={14} aria-hidden="true" /> Exit practice
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {run && (
                <div
                  className={`arena-stats${activeMode === 'tracking' || isSoloReactionRun ? ' three-stats' : ''}`}
                  aria-live="off"
                >
                  <div className={isSoloReactionRun ? 'stat-attempts' : undefined}>
                    <span>{isSoloReactionRun ? 'Attempts' : 'Time left'}</span>
                    {isSoloReactionRun && (
                      <div className="attempt-pips" aria-hidden="true">
                        {Array.from({ length: REACTION_ATTEMPT_COUNT }, (_, idx) => {
                          const isFilled = idx < snapshot.reactionTimes.length;
                          const isBest = isFilled && idx === fastestLiveIndex;
                          return (
                            <span
                              key={idx}
                              className={`attempt-pip${isFilled ? ' is-filled' : ''}${isBest ? ' is-best' : ''}`}
                            />
                          );
                        })}
                      </div>
                    )}
                    <strong className="mono">
                      {isSoloReactionRun
                        ? `${snapshot.reactionTimes.length} / ${REACTION_ATTEMPT_COUNT}`
                        : formatTime(snapshot.remainingMs / 1000)}
                    </strong>
                  </div>
                  <div>
                    <span>
                      {activeMode === 'reaction' ? 'Last reaction' : activeMode === 'tracking' ? 'On target' : 'Hits'}
                    </span>
                    <strong className="mono">
                      {activeMode === 'reaction'
                        ? snapshot.reactionTimes.length
                          ? `${Math.round(snapshot.reactionTimes.at(-1)!)} ms`
                          : '—'
                        : activeMode === 'tracking'
                          ? `${snapshot.trackingPercent.toFixed(1)}%`
                          : snapshot.hits}
                    </strong>
                  </div>
                  <div>
                    <span>
                      {activeMode === 'reaction' ? 'Best attempt' : activeMode === 'tracking' ? 'Time on target' : 'Accuracy'}
                    </span>
                    <strong className="mono">
                      {activeMode === 'reaction'
                        ? fastestLiveReaction !== null
                          ? `${Math.round(fastestLiveReaction)} ms`
                          : '—'
                        : activeMode === 'tracking'
                          ? `${(snapshot.trackingPercent / 100 * snapshot.elapsedMs / 1000).toFixed(1)}s`
                          : formatHitsAccuracy(snapshot.hits, snapshot.misses)}
                    </strong>
                  </div>
                  {activeMode !== 'tracking' && !isSoloReactionRun && (
                    <div>
                      <span>
                        {activeMode === 'flick' ? 'Average flick' : activeMode === 'target' ? 'Hits / second' : 'Valid attempts'}
                      </span>
                      <strong className="mono">
                        {activeMode === 'flick'
                          ? snapshot.hits
                            ? `${Math.round(snapshot.averageHitMs)} ms`
                            : '—'
                          : activeMode === 'target'
                            ? (snapshot.elapsedMs ? snapshot.hits / (snapshot.elapsedMs / 1000) : 0).toFixed(2)
                            : snapshot.reactionTimes.length}
                      </strong>
                    </div>
                  )}
                </div>
              )}

              {fullscreenError && <p className="error-message" role="alert">{fullscreenError}</p>}

              {run?.config.guided && (
                <div
                  className="stage-progress-bar"
                  role="progressbar"
                  aria-valuenow={Math.round(guideProgress)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Warmup progress"
                >
                  <div className="stage-progress-fill" style={{ width: `${guideProgress}%` }} />
                </div>
              )}
            </section>

            {!run && (
              <section className="summary-strip" aria-label="Drill summary">
                <article className="summary-card">
                  <span className="summary-label">Personal best</span>
                  <div className="summary-kpi mono">
                    {personalBest ? (
                      <>
                        <TrendingUp size={20} className="summary-kpi-icon" aria-hidden="true" />
                        <span>{scoreLabel(personalBest)}</span>
                      </>
                    ) : (
                      <span>—</span>
                    )}
                  </div>
                  <p className="summary-sub">{pbSubtitle}</p>
                </article>

                <article className="summary-card">
                  {activeMode === 'reaction' ? (
                    <>
                      <span className="summary-label">Signal sequence</span>
                      <div className="signal-swatches" aria-label="Wait on green, click on red, early clicks turn amber">
                        <span className="signal-swatch signal-wait">
                          <i aria-hidden="true" />Wait
                        </span>
                        <ArrowRight size={12} className="signal-arrow" aria-hidden="true" />
                        <span className="signal-swatch signal-ready">
                          <i aria-hidden="true" />Click
                        </span>
                        <ArrowRight size={12} className="signal-arrow" aria-hidden="true" />
                        <span className="signal-swatch signal-early">
                          <i aria-hidden="true" />Early
                        </span>
                      </div>
                      <p className="summary-sub">
                        Your score is the median of 5 valid hits. Early clicks retry free.
                      </p>
                    </>
                  ) : (
                    <>
                      <span className="summary-label">How it works</span>
                      <p className="summary-body">{SUMMARY_HOW_TO[activeMode].body}</p>
                      <p className="summary-sub">{SUMMARY_HOW_TO[activeMode].note}</p>
                    </>
                  )}
                </article>

                <article className="summary-card">
                  <span className="summary-label">Controls</span>
                  <p className="summary-body">
                    <strong>{activeMode === 'tracking' ? 'Mouse or trackpad' : 'Click or Space'}</strong>
                  </p>
                  <p className="summary-sub">Esc pauses</p>
                  <button
                    type="button"
                    className="summary-link"
                    onClick={() => requestLeave({ type: 'progress' })}
                  >
                    View score history <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </article>
              </section>
            )}
          </>
        )}
      </main>

      <footer className="site-footer">
        <div className="footer-inner">
          <span>
            {storageError || tileStorageError
              ? 'Some scores are available for this visit only.'
              : 'Scores stay in this browser.'}
          </span>
          <span className="footer-sep" aria-hidden="true">·</span>
          <span>Mouse settings, screen size, and hardware affect comparisons.</span>
        </div>
      </footer>

      <dialog
        ref={leaveDialogRef}
        className="progress-dialog progress-reset-dialog"
        aria-labelledby={leaveTitleId}
        aria-describedby={leaveDescId}
        onCancel={() => setPendingLeave(null)}
        onClose={() => setPendingLeave(null)}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const clickedOutside =
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom;
          if (event.target === event.currentTarget && clickedOutside) {
            setPendingLeave(null);
          }
        }}
      >
        <button
          type="button"
          className="progress-dialog-close"
          aria-label="Stay in active drill"
          onClick={() => setPendingLeave(null)}
        >
          <X size={20} aria-hidden="true" />
        </button>
        <h2 id={leaveTitleId}>Leave active drill?</h2>
        <p id={leaveDescId} className="muted">
          Your current drill is paused. Leaving now will discard this attempt.
        </p>
        <div className="progress-dialog-actions">
          <button
            ref={stayBtnRef}
            type="button"
            className="btn btn-secondary"
            onClick={() => setPendingLeave(null)}
          >
            Stay in drill
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              const action = pendingLeave;
              setPendingLeave(null);
              if (action) applyLeave(action);
            }}
          >
            Leave drill
          </button>
        </div>
      </dialog>
    </div>
  );
}
