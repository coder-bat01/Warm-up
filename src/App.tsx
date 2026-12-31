import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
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
  SlidersHorizontal,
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
  loadSettings,
  metricName,
  readSessions,
  saveSession,
  saveSettings,
  scoreLabel,
  scoreValue,
} from './progress';
import { readTileRuns, saveTileRun } from './tileProgress';
import { DEFAULT_SETTINGS, MODES, ROUTINE } from './types';
import type { Mode, RunConfig, SessionResult, Settings, Snapshot, Speed, TargetSize } from './types';
import type { TileRun } from './tileTypes';

const icons: Record<Mode, LucideIcon> = {
  reaction: Zap,
  target: Target,
  flick: MousePointer2,
  tracking: Focus,
};

const SIDEBAR_LABELS: Record<Mode, string> = {
  target: 'Targets',
  reaction: 'Reaction',
  flick: 'Flicks',
  tracking: 'Tracking',
};

const BEFORE_TILE_MODES: readonly Mode[] = ['reaction'];
const AFTER_TILE_MODES: readonly Mode[] = ['flick', 'tracking', 'target'];

const IDLE_HEADINGS: Record<Mode, string> = {
  target: 'Hit the target.',
  reaction: 'Wait for the signal.',
  flick: 'Go from side to side.',
  tracking: 'Stay inside the target.',
};

const IDLE_INSTRUCTIONS: Record<Mode, string> = {
  target: 'Each hit spawns a new target. Off-target clicks count as misses.',
  reaction: 'Green means wait. Click anywhere when the arena turns red. Finish five valid attempts.',
  flick: 'Hit alternating targets on opposite sides. A miss counts, but the target stays put.',
  tracking: 'Follow the moving target with your cursor. No clicks needed. Your score is the percentage of time spent inside.',
};

const TOTAL_WARMUP_SECONDS = ROUTINE.reduce((sum, step) => sum + step.duration, 0);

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

function DrillPreview({ mode }: { mode: Mode }) {
  return (
    <svg className="drill-preview" viewBox="0 0 240 140" fill="none" aria-hidden="true">
      {mode === 'target' ? (
        <>
          <path className="preview-guide" d="M120 16v20m0 68v20M66 70H86m68 0h20" />
          <circle className="preview-target" cx="120" cy="70" r="24" />
          <path d="M120 62v16m-8-8h16" stroke="#39271e" strokeWidth="1.5" />
        </>
      ) : mode === 'reaction' ? (
        <>
          <rect className="preview-wait" x="28" y="46" width="52" height="48" />
          <rect className="preview-ready" x="160" y="46" width="52" height="48" />
          <path className="preview-guide" d="M96 70h48m-8-7 8 7-8 7" />
          <text className="preview-word" x="54" y="75" textAnchor="middle">Wait</text>
          <text className="preview-word" x="186" y="75" textAnchor="middle">Click</text>
        </>
      ) : mode === 'flick' ? (
        <>
          <path className="preview-guide" d="M68 91 171 49m-9-3 9 3-4 9" strokeDasharray="4 5" />
          <circle className="preview-target-outline" cx="44" cy="98" r="21" />
          <circle className="preview-target" cx="196" cy="42" r="21" />
        </>
      ) : (
        <>
          <path className="preview-guide" d="M28 102C70 5 158 135 212 36" strokeDasharray="4 5" />
          <circle className="preview-target" cx="116" cy="70" r="20" />
          <path d="m108 60 8 20 3-8 9-4Z" fill="#39271e" stroke="#ffc8a6" strokeWidth="1" />
        </>
      )}
    </svg>
  );
}

function ResultCard({ result, sessions }: { result: SessionResult; sessions: SessionResult[] }) {
  const best = getBest(sessions, result);
  const isBest = scoreValue(result) !== null && best && scoreValue(best) === scoreValue(result);
  const Icon = icons[result.mode];
  const modeMeta = MODES.find((m) => m.id === result.mode) ?? MODES[0];

  return (
    <div className="result-card">
      <div className="result-title">
        <span className="result-icon" aria-hidden="true">
          <Icon size={20} aria-hidden="true" />
        </span>
        <h3>{modeMeta.name}</h3>
        {isBest && (
          <span className="record-badge">
            <TrendingUp size={13} aria-hidden="true" /> Personal best
          </span>
        )}
      </div>
      <div className="result-primary">
        <strong>{scoreLabel(result)}</strong>
        <span>{metricName(result.mode)}</span>
      </div>
      <div className="result-details">
        {result.mode === 'reaction' ? (
          <>
            <span>Best attempt <b>{result.reactionTimes.length ? `${Math.round(Math.min(...result.reactionTimes))} ms` : '—'}</b></span>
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
            <span key={`${result.id}-attempt-${i + 1}-${time}`}>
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
      setSnapshot({ ...emptySnapshot, remainingMs: next.duration * 1000 });
      setRun({
        config: { ...run.config, mode: next.mode, settings: { ...run.config.settings, duration: next.duration } },
        step,
        key: ++serial.current,
      });
    } else {
      setRun(null);
      setFinished(true);
    }
  }, [run]);

  const onTileComplete = useCallback((result: TileRun) => {
    if (!saveTileRun(result)) setTileStorageError(true);
    setTileRuns((previous) => [result, ...previous]);
  }, []);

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

  const applyLeave = useCallback((action: PendingLeave) => {
    switch (action.type) {
      case 'mode':
        exit(false);
        setFullscreenError('');
        setTileSelected(false);
        setMode(action.mode);
        break;
      case 'tile':
        exit(false);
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
    if (run) {
      engineRef.current?.pause();
      setPendingLeave(action);
      return;
    }
    applyLeave(action);
  }, [run, applyLeave]);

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

  const selectMode = (next: Mode) => requestLeave({ type: 'mode', mode: next });
  const restart = () => start(run?.config.guided ?? wasGuided);

  const renderModeButton = (modeId: Mode) => {
    const item = MODES.find((m) => m.id === modeId);
    if (!item) return null;
    const ModeIcon = icons[item.id];
    const isSelected = !tileSelected && activeMode === item.id;
    return (
      <button
        type="button"
        key={item.id}
        className={`mode-button${isSelected ? ' selected' : ''}`}
        aria-pressed={isSelected}
        onClick={() => selectMode(item.id)}
        title={item.name}
      >
        <span className="mode-icon" aria-hidden="true">
          <ModeIcon size={22} strokeWidth={1.6} aria-hidden="true" />
        </span>
        <span className="mode-copy">
          <strong>{SIDEBAR_LABELS[item.id]}</strong>
          <small>{item.short}</small>
        </span>
      </button>
    );
  };

  const completedSeconds = run?.config.guided
    ? ROUTINE.slice(0, run.step).reduce((sum, step) => sum + step.duration, 0)
    : 0;
  const guideProgress = run?.config.guided
    ? Math.min(100, (completedSeconds + snapshot.elapsedMs / 1000) / TOTAL_WARMUP_SECONDS * 100)
    : finished && wasGuided
      ? 100
      : 0;

  return (
    <div className={`app-shell${run ? ' is-practicing' : ''}`}>
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <header className="site-header">
        <button
          type="button"
          className="brand"
          onClick={() => requestLeave({ type: 'home' })}
          aria-label="Warmup home"
        >
          <span className="brand-mark" aria-hidden="true">w<span className="brand-spark" /></span> warmup<span className="brand-dot">.</span>
        </button>
        <nav aria-label="Main navigation">
          <button
            type="button"
            className={view === 'practice' ? 'nav-link active' : 'nav-link'}
            aria-current={view === 'practice' ? 'page' : undefined}
            onClick={() => setView('practice')}
          >
            Practice
          </button>
          <button
            type="button"
            className={view === 'progress' ? 'nav-link active' : 'nav-link'}
            aria-current={view === 'progress' ? 'page' : undefined}
            onClick={() => requestLeave({ type: 'progress' })}
          >
            Your progress
          </button>
        </nav>
      </header>

      <main id="main-content" className="workspace" tabIndex={-1}>
        {view === 'progress' ? (
          <ProgressView
            sessions={sessions}
            onPractice={() => setView('practice')}
            onReset={() => {
              if (clearSessions()) {
                setSessions([]);
                setStorageError(false);
              } else {
                setStorageError(true);
              }
            }}
          />
        ) : (
          <div className="practice-layout">
            <aside className="mode-sidebar" aria-label="Practice navigation">
              <h2 className="mode-sidebar-heading">Practice modes</h2>
              <div className="mode-list" role="group" aria-label="Practice modes">
                {BEFORE_TILE_MODES.map(renderModeButton)}
                <button
                  type="button"
                  className={`mode-button${tileSelected ? ' selected' : ''}`}
                  aria-pressed={tileSelected}
                  onClick={() => requestLeave({ type: 'tile' })}
                  title="Don’t tap"
                >
                  <span className="mode-icon" aria-hidden="true">
                    <Grid2X2 size={22} strokeWidth={1.6} aria-hidden="true" />
                  </span>
                  <span className="mode-copy">
                    <strong>Don’t tap</strong>
                    <small>Black tiles only</small>
                  </span>
                </button>
                {AFTER_TILE_MODES.map(renderModeButton)}
              </div>
              <button
                type="button"
                className="routine-entry"
                onClick={() => start(true)}
                title="30s reaction, 60s targets, 30s flicks, 60s tracking. Medium targets and steady tracking. Countdowns add about 12 seconds."
              >
                <span className="routine-clock" aria-hidden="true">
                  <Clock3 size={19} strokeWidth={1.5} aria-hidden="true" />
                </span>
                <span className="routine-label">
                  3-minute warmup<small>Run all four drills</small>
                </span>
                <span className="routine-short" aria-hidden="true">3 min</span>
                <ArrowRight size={15} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </aside>

            <div className="practice-content">
              {tileSelected ? (
                <TilePractice runs={tileRuns} storageError={tileStorageError} onSave={onTileComplete} />
              ) : (
                <>
                  <section className="practice-card" ref={practiceRef} aria-label="Practice station">
                    <div className="arena-header">
                      <div className="arena-heading">
                        <h1>{finished ? (wasGuided ? 'Warmup complete' : 'Session complete') : selected.name}</h1>
                        {run && (
                          <span className="session-state">
                            <span
                              className={snapshot.phase === 'paused' ? 'state-dot paused' : 'state-dot'}
                              aria-hidden="true"
                            />
                            {snapshot.phase === 'paused' ? 'Paused' : snapshot.phase === 'countdown' ? 'Getting ready' : 'In practice'}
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
                              onClick={() => exit()}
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

                    {!run && !finished && mode !== 'reaction' && (
                      <details className="setup" key={mode}>
                        <summary>
                          <span className="setup-title">
                            <SlidersHorizontal size={15} aria-hidden="true" /> Session setup
                          </span>
                          <span className="setup-values">
                            {settings.duration} seconds · {settings.size} targets
                            {mode === 'tracking' ? ` · ${settings.speed} speed` : ''}
                          </span>
                          <span className="setup-change">
                            <span className="setup-show">Change</span>
                            <span className="setup-hide">Hide settings</span>
                            <ChevronDown size={14} aria-hidden="true" />
                          </span>
                        </summary>
                        <div className="setup-panel">
                          <div className="setup-fields">
                            <label htmlFor="practice-duration">
                              Duration
                              <select
                                id="practice-duration"
                                value={settings.duration}
                                onChange={(e) => updateSettings({ duration: Number(e.target.value) as 30 | 60 })}
                              >
                                <option value={30}>30 seconds</option>
                                <option value={60}>60 seconds</option>
                              </select>
                            </label>
                            <label htmlFor="practice-size">
                              Target size
                              <select
                                id="practice-size"
                                value={settings.size}
                                onChange={(e) => updateSettings({ size: e.target.value as TargetSize })}
                              >
                                <option value="easy">Easy — 76 px</option>
                                <option value="medium">Medium — 52 px</option>
                                <option value="hard">Hard — 32 px</option>
                              </select>
                            </label>
                            {mode === 'tracking' && (
                              <label htmlFor="practice-speed">
                                Movement speed
                                <select
                                  id="practice-speed"
                                  value={settings.speed}
                                  onChange={(e) => updateSettings({ speed: e.target.value as Speed })}
                                >
                                  <option value="slow">Slow</option>
                                  <option value="steady">Steady</option>
                                  <option value="fast">Fast</option>
                                </select>
                              </label>
                            )}
                          </div>
                          <p>Setup is optional. Start whenever you’re ready.</p>
                        </div>
                      </details>
                    )}

                    {!finished && activeMode === 'tracking' && isCoarsePointer && (
                      <div className="session-format" role="note">
                        <span className="setup-values">Tracking needs a mouse or trackpad cursor — touch input is not tracked in this drill.</span>
                      </div>
                    )}

                    {(run?.config.guided || (finished && wasGuided)) && (
                      <div className="guide-strip">
                        <span>
                          <Flame size={15} aria-hidden="true" /> 3-minute warmup
                        </span>
                        <div className="guide-steps">
                          {ROUTINE.map((step, index) => {
                            const isDone = index < (run?.step ?? ROUTINE.length);
                            const isCurrent = index === run?.step;
                            const stepMeta = MODES.find((m) => m.id === step.mode) ?? MODES[0];
                            return (
                              <span
                                key={step.mode}
                                className={isDone ? 'done' : isCurrent ? 'current' : ''}
                                aria-current={isCurrent ? 'step' : undefined}
                              >
                                {isDone ? (
                                  <Check size={13} aria-hidden="true" />
                                ) : (
                                  <span className="step-number">{index + 1}</span>
                                )}
                                <b>{stepMeta.short}</b>
                                {isDone && <span className="sr-only"> (completed)</span>}
                              </span>
                            );
                          })}
                        </div>
                        <span className="mono">{Math.round(guideProgress)}%</span>
                        <div
                          className="guide-progress"
                          role="progressbar"
                          aria-valuenow={Math.round(guideProgress)}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label="Warmup progress"
                          style={{ width: `${guideProgress}%` }}
                        />
                      </div>
                    )}

                    {finished && (
                      <div className="results-screen">
                        <div className="results-heading">
                          <span className="completion-check" aria-hidden="true">
                            <Check size={24} aria-hidden="true" />
                          </span>
                          <div>
                            <h2 ref={resultsHeadingRef} tabIndex={-1}>
                              {wasGuided ? 'Warmup results' : 'Session results'}
                            </h2>
                            <p>
                              {wasGuided
                                ? 'All four drills completed. Scores are below.'
                                : 'Compare your score with earlier sessions in Your progress.'}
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
                    >
                      {!run && !finished && (
                        <div className="idle-screen">
                          <div className="idle-visual" aria-hidden="true">
                            <DrillPreview mode={mode} />
                          </div>
                          <div className="idle-copy">
                            <h2>{IDLE_HEADINGS[mode]}</h2>
                            <p className="idle-instruction">{IDLE_INSTRUCTIONS[mode]}</p>
                            <button
                              ref={startBtnRef}
                              type="button"
                              className="btn btn-primary start-button"
                              onClick={() => start(false)}
                            >
                              <Play size={16} fill="currentColor" aria-hidden="true" /> Start
                            </button>
                          </div>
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
                        className={`arena-stats${activeMode === 'tracking' || (activeMode === 'reaction' && run.config.reactionStyle === 'rounds') ? ' three-stats' : ''}`}
                        aria-live="off"
                      >
                        <div>
                          <span>
                            {activeMode === 'reaction' && run.config.reactionStyle === 'rounds' ? 'Attempts' : 'Time left'}
                          </span>
                          <strong className="mono">
                            {activeMode === 'reaction' && run.config.reactionStyle === 'rounds'
                              ? `${snapshot.reactionTimes.length} / 5`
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
                              ? snapshot.reactionTimes.length
                                ? `${Math.round(Math.min(...snapshot.reactionTimes))} ms`
                                : '—'
                              : activeMode === 'tracking'
                                ? `${(snapshot.trackingPercent / 100 * snapshot.elapsedMs / 1000).toFixed(1)}s`
                                : formatHitsAccuracy(snapshot.hits, snapshot.misses)}
                          </strong>
                        </div>
                        {activeMode !== 'tracking' && (activeMode !== 'reaction' || run.config.reactionStyle === 'timed') && (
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
                  </section>

                  <div className="context-row">
                    {run ? (
                      <span className="keyboard-note">
                        <kbd>esc</kbd> to pause or resume
                      </span>
                    ) : (
                      <details className="how-to" key={activeMode}>
                        <summary>
                          How it works <ChevronDown size={14} aria-hidden="true" />
                        </summary>
                        <p>{selected.instruction}</p>
                        <small>
                          {activeMode === 'reaction'
                            ? 'Your score is the median of valid reactions.'
                            : activeMode === 'tracking'
                              ? 'Tracking needs a mouse or trackpad.'
                              : 'Accuracy is hits divided by all clicks.'}
                        </small>
                      </details>
                    )}
                    {!run && !finished && (
                      <div className="personal-best">
                        <TrendingUp size={15} aria-hidden="true" />
                        <span>Personal best</span>
                        <strong>{personalBest ? scoreLabel(personalBest) : 'No score yet'}</strong>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </main>

      <footer>
        <span>
          {storageError || tileStorageError ? 'Some scores are available for this visit only.' : 'Scores stay in this browser.'}
        </span>
        <span>Mouse settings, screen size, and hardware affect comparisons.</span>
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
