import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  Grid2X2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  TrendingUp,
  X,
} from 'lucide-react';
import { TileGame } from './tileGame';
import { getTileBest, tileScoreLabel } from './tileProgress';
import { PATTERN_COUNT, TILE_MODES } from './tileTypes';
import type { TileMode, TileRun, TileSnapshot } from './tileTypes';

interface TilePracticeProps {
  runs: TileRun[];
  storageError: boolean;
  onSave(result: TileRun): void;
  onOpenProgress(): void;
}

const previewCells = Array.from({ length: 16 }, (_, index) => index);
const emptySnapshot: TileSnapshot = {
  phase: 'countdown',
  countdown: 3,
  elapsedMs: 0,
  remainingMs: 30000,
  taps: 0,
  patterns: 0,
};
const endLabels = {
  white: 'White tile tapped',
  timeout: 'Time’s up',
  complete: 'All patterns cleared',
};
const historyDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

const formatRunDate = (completedAt: string): string => {
  const timestamp = Date.parse(completedAt);
  return Number.isFinite(timestamp) ? historyDate.format(new Date(timestamp)) : '—';
};

const formatRunScore = (item: TileRun): string =>
  item.mode === 'pattern' && item.reason !== 'complete'
    ? `${item.taps} / ${PATTERN_COUNT * 4} tiles`
    : tileScoreLabel(item);

export default function TilePractice({
  runs,
  storageError,
  onSave,
  onOpenProgress,
}: TilePracticeProps) {
  const [mode, setMode] = useState<TileMode>('frenzy');
  const [run, setRun] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<TileSnapshot>(emptySnapshot);
  const [result, setResult] = useState<TileRun | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState('');
  const [confirmExit, setConfirmExit] = useState(false);

  const stageRef = useRef<HTMLElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<TileGame | null>(null);
  const serial = useRef(0);
  const resultRef = useRef<HTMLDivElement>(null);
  const startBtnRef = useRef<HTMLButtonElement>(null);
  const resumeBtnRef = useRef<HTMLButtonElement>(null);
  const leaveDialogRef = useRef<HTMLDialogElement>(null);
  const stayBtnRef = useRef<HTMLButtonElement>(null);
  const phaseRef = useRef<TileSnapshot['phase']>(emptySnapshot.phase);
  const prevPhaseRef = useRef<TileSnapshot['phase'] | null>(null);
  const wasInRunRef = useRef(false);
  const wasConfirmingExitRef = useRef(false);

  const leaveTitleId = useId();
  const leaveDescId = useId();

  const selected = TILE_MODES.find((item) => item.id === mode) ?? TILE_MODES[0];
  const { best, recent } = useMemo(
    () => ({
      best: getTileBest(runs, mode),
      recent: runs.filter((item) => item.mode === mode).slice(0, 3),
    }),
    [runs, mode],
  );
  const running = run !== null;
  const isPaused = snapshot.phase === 'paused';

  const handleSnapshot = useCallback((next: TileSnapshot) => {
    phaseRef.current = next.phase;
    setSnapshot(next);
  }, []);

  const start = useCallback(() => {
    setFullscreenError('');
    setConfirmExit(false);
    setResult(null);
    phaseRef.current = 'countdown';
    setSnapshot({
      ...emptySnapshot,
      remainingMs: mode === 'endurance' ? 10000 : mode === 'frenzy' ? 30000 : 0,
    });
    setRun(++serial.current);
  }, [mode]);

  const exit = useCallback(() => {
    setFullscreenError('');
    setConfirmExit(false);
    setRun(null);
    setResult(null);
    if (document.fullscreenElement && document.fullscreenElement === stageRef.current) {
      void document.exitFullscreen().catch(() =>
        setFullscreenError('Use your browser’s fullscreen control to exit fullscreen.'),
      );
    }
  }, []);

  const requestExit = useCallback(() => {
    if (running && snapshot.elapsedMs > 0) {
      engineRef.current?.pause();
      setConfirmExit(true);
      return;
    }
    exit();
  }, [running, snapshot.elapsedMs, exit]);

  const selectMode = (next: TileMode) => {
    if (running) return;
    wasInRunRef.current = false;
    exit();
    setMode(next);
  };

  const toggleFullscreen = async () => {
    setFullscreenError('');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (stageRef.current?.requestFullscreen) await stageRef.current.requestFullscreen();
      else setFullscreenError('Fullscreen is not supported by this browser.');
    } catch {
      setFullscreenError('Fullscreen is unavailable. You can still practice in this window.');
    }
  };

  const onComplete = useCallback(
    (completed: TileRun) => {
      onSave(completed);
      setConfirmExit(false);
      setResult(completed);
      setRun(null);
    },
    [onSave],
  );

  useEffect(() => {
    if (run === null || !boardRef.current) return;
    const engine = new TileGame(boardRef.current, mode, {
      onUpdate: handleSnapshot,
      onComplete,
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [run, mode, handleSnapshot, onComplete]);

  useEffect(() => {
    const changed = () =>
      setFullscreen(
        document.fullscreenElement !== null && document.fullscreenElement === stageRef.current,
      );
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  useEffect(() => {
    if (!running) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (leaveDialogRef.current?.open) return;
      event.preventDefault();
      if (phaseRef.current === 'paused') engineRef.current?.resume();
      else engineRef.current?.pause();
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [running]);

  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);

  useEffect(() => {
    if (running) {
      wasInRunRef.current = true;
      return;
    }
    prevPhaseRef.current = null;
    if (!result && wasInRunRef.current) {
      wasInRunRef.current = false;
      startBtnRef.current?.focus();
    }
  }, [running, result]);

  useEffect(() => {
    if (!running || confirmExit) return;
    if (snapshot.phase === prevPhaseRef.current) return;
    prevPhaseRef.current = snapshot.phase;
    if (snapshot.phase === 'paused') {
      resumeBtnRef.current?.focus();
    } else if (snapshot.phase === 'running') {
      if (mode === 'pattern') {
        boardRef.current?.focus();
      } else {
        const firstBlack =
          boardRef.current?.querySelector<HTMLButtonElement>('[data-state="black"]:not(:disabled)') ??
          boardRef.current?.querySelector<HTMLButtonElement>('[data-state="black"]');
        if (firstBlack) firstBlack.focus();
        else boardRef.current?.focus();
      }
    }
  }, [running, snapshot.phase, confirmExit, mode]);

  useEffect(() => {
    if (!running || mode !== 'pattern' || snapshot.phase !== 'running') return;
    if (snapshot.patternStage === 'recall') {
      const boardHost = boardRef.current;
      const activeEl = document.activeElement;
      if (boardHost && (activeEl === boardHost || activeEl === document.body || boardHost.contains(activeEl))) {
        const firstEnabled = boardHost.querySelector<HTMLButtonElement>('.tile-cell:not(:disabled)');
        firstEnabled?.focus();
      }
    }
  }, [running, mode, snapshot.phase, snapshot.patternStage]);

  useEffect(() => {
    const dialog = leaveDialogRef.current;
    if (!dialog) return;
    if (confirmExit) {
      wasConfirmingExitRef.current = true;
      if (!dialog.open) dialog.showModal();
      stayBtnRef.current?.focus();
    } else {
      if (dialog.open) dialog.close();
      if (wasConfirmingExitRef.current) {
        wasConfirmingExitRef.current = false;
        if (running && phaseRef.current === 'paused') {
          resumeBtnRef.current?.focus();
        }
      }
    }
  }, [confirmExit, running]);

  const statusAnnouncement = !running
    ? ''
    : snapshot.phase === 'countdown'
      ? `Starting in ${snapshot.countdown}`
      : isPaused
        ? 'Session paused'
        : mode === 'pattern'
          ? snapshot.patternStage === 'memorize'
            ? 'Memorize the 4 black tiles'
            : 'Board hidden — tap the 4 black tiles from memory'
          : 'Go — black tiles only';

  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {statusAnnouncement}
      </div>

      <section
        className="stage-band stage-band--tile"
        ref={stageRef}
        aria-label="Don’t tap practice"
      >
        <div className="stage-bar">
          <div className="stage-pills" role="group" aria-label="Don’t tap modes">
            {TILE_MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`stage-pill${mode === item.id ? ' selected' : ''}`}
                aria-label={`${item.name} mode`}
                aria-pressed={mode === item.id}
                disabled={running}
                title={running ? 'Finish or exit current run to switch mode' : undefined}
                onClick={() => selectMode(item.id)}
              >
                {item.name}
              </button>
            ))}
          </div>

          {running && (
            <span className="session-state">
              <span
                className={isPaused ? 'state-dot paused' : 'state-dot'}
                aria-hidden="true"
              />
              {isPaused
                ? 'Paused'
                : snapshot.phase === 'countdown'
                  ? 'Getting ready'
                  : mode === 'pattern'
                    ? snapshot.patternStage === 'memorize'
                      ? 'Memorize'
                      : 'Recall'
                    : 'In practice'}
            </span>
          )}

          <div className="arena-actions">
            {running && (
              <>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() =>
                    isPaused ? engineRef.current?.resume() : engineRef.current?.pause()
                  }
                  aria-label={isPaused ? 'Resume practice' : 'Pause practice'}
                  title={isPaused ? 'Resume (Esc)' : 'Pause (Esc)'}
                >
                  {isPaused ? (
                    <Play size={18} aria-hidden="true" />
                  ) : (
                    <Pause size={18} aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="icon-button"
                  onClick={start}
                  aria-label="Restart session"
                  title="Restart"
                >
                  <RotateCcw size={18} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  onClick={requestExit}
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

        {(running || result !== null) && <h1 className="sr-only">Don’t tap</h1>}

        <div className="tile-play-area" hidden={result !== null}>
          <div className="tile-stage">
            <div className="tile-engine-host" ref={boardRef} tabIndex={-1} />
            {!running && !result && (
              <div className="tile-board tile-preview" aria-hidden="true">
                {previewCells.map((index) => (
                  <span
                    key={index}
                    className="tile-cell"
                    data-state={
                      index === 1 ||
                      index === 6 ||
                      index === 12 ||
                      (mode === 'pattern' && index === 8)
                        ? 'black'
                        : 'white'
                    }
                  />
                ))}
              </div>
            )}
            {running && snapshot.phase === 'countdown' && (
              <div className="arena-overlay tile-countdown">
                <span className="eyebrow">Starting in</span>
                <strong className="countdown-number">{snapshot.countdown}</strong>
                <p>{mode === 'pattern' ? 'Memorize the 4 black tiles before they hide.' : 'Black tiles only.'}</p>
              </div>
            )}
            {running && isPaused && (
              <div
                className="arena-overlay tile-pause"
                role="dialog"
                aria-modal="true"
                aria-labelledby="tile-pause-heading"
              >
                <Pause size={22} className="pause-symbol" aria-hidden="true" />
                <h3 id="tile-pause-heading">Session paused</h3>
                <p>Your time and tiles stay put.</p>
                <button
                  type="button"
                  ref={resumeBtnRef}
                  className="btn btn-primary"
                  onClick={() => engineRef.current?.resume()}
                >
                  <Play size={15} aria-hidden="true" /> Resume session
                </button>
              </div>
            )}
          </div>

          <div className="tile-play-copy">
            {!running ? (
              <>
                <h1>Don’t tap</h1>
                <p className="idle-instruction">{selected.rule}</p>
                <button
                  type="button"
                  ref={startBtnRef}
                  className="btn btn-primary hero-start-btn"
                  onClick={start}
                >
                  <Play size={16} fill="currentColor" aria-hidden="true" /> Start
                </button>
              </>
            ) : (
              <>
                <span className="eyebrow">
                  {mode === 'pattern' ? 'Patterns cleared' : 'Successful taps'}
                </span>
                <strong className="tile-live-score mono">
                  {mode === 'pattern' ? `${snapshot.patterns} / ${PATTERN_COUNT}` : snapshot.taps}
                </strong>
                <div className="tile-live-time">
                  <span>{mode === 'pattern' ? 'Active time' : 'Time left'}</span>
                  <strong className="mono">
                    {mode === 'pattern'
                      ? seconds(snapshot.elapsedMs)
                      : `${(snapshot.remainingMs / 1000).toFixed(1)} s`}
                  </strong>
                </div>
                <p className="tile-live-note">
                  {mode === 'endurance'
                    ? `${40 - (snapshot.taps % 40)} more taps earns +10 seconds.`
                    : mode === 'pattern'
                      ? snapshot.patternStage === 'memorize'
                        ? `Memorize the 4 black tiles… (${snapshot.taps} / ${PATTERN_COUNT * 4} cleared)`
                        : `Board hidden — tap the 4 black tiles from memory. (${snapshot.taps} / ${PATTERN_COUNT * 4})`
                      : 'Black tiles only. One white tile ends the round.'}
                </p>
                <span className="tile-input-note">
                  Tab or Arrow keys to select a tile, then Enter or Space to tap.
                </span>
              </>
            )}
          </div>
        </div>

        {result && (
          <div
            className="results-panel tile-results"
            ref={resultRef}
            tabIndex={-1}
            role="region"
            aria-labelledby="tile-results-heading"
          >
            <div className="results-heading">
              <span className="completion-check" aria-hidden="true">
                {result.reason === 'complete' ? (
                  <Check size={24} aria-hidden="true" />
                ) : (
                  <Grid2X2 size={24} aria-hidden="true" />
                )}
              </span>
              <div>
                <h2 id="tile-results-heading">{endLabels[result.reason]}</h2>
                <p>
                  {result.reason === 'white'
                    ? 'Only black tiles count. Start another round when you’re ready.'
                    : result.reason === 'complete'
                      ? 'All 10 patterns completed. Lower time is better.'
                      : 'Round complete. More successful taps is better.'}
                </p>
              </div>
            </div>
            <div className="result-card">
              <div className="result-title">
                <h3>{selected.name}</h3>
                {best?.id === result.id && (
                  <span className="record-badge">
                    <TrendingUp size={13} aria-hidden="true" /> Personal best
                  </span>
                )}
              </div>
              <div className="result-primary">
                <strong>
                  {mode === 'pattern' && result.reason !== 'complete'
                    ? `${result.taps} / ${PATTERN_COUNT * 4}`
                    : tileScoreLabel(result)}
                </strong>
                <span>
                  {mode === 'pattern'
                    ? result.reason === 'complete'
                      ? 'Complete-run time'
                      : 'Tiles cleared'
                    : 'Successful taps'}
                </span>
              </div>
              <div className="result-details">
                <span>
                  Active time <b>{seconds(result.activeMs)}</b>
                </span>
                {mode === 'pattern' && (
                  <span>
                    Patterns cleared <b>{result.patterns} / {PATTERN_COUNT}</b>
                  </span>
                )}
              </div>
            </div>
            <div className="results-actions">
              <button type="button" className="btn btn-primary" onClick={start}>
                <RotateCcw size={16} aria-hidden="true" /> Repeat
              </button>
              <button type="button" className="btn btn-secondary" onClick={exit}>
                Back to practice
              </button>
            </div>
            <p className="saved-note">
              {storageError
                ? 'Available this visit. Browser storage is unavailable.'
                : 'Saved on this device. Tile scores are separate from cursor drills.'}
            </p>
          </div>
        )}

        {fullscreenError && (
          <p className="error-message" role="alert">
            {fullscreenError}
          </p>
        )}
      </section>

      {!running && (
        <section className="summary-strip" aria-label="Don’t tap summary">
          <div className="summary-card">
            <h2>Personal best</h2>
            <strong className="summary-kpi mono">
              {best ? tileScoreLabel(best) : 'No score yet'}
            </strong>
            <span className="summary-sub">{selected.name}</span>
          </div>

          <div className="summary-card">
            <h2>Mode rules</h2>
            <p className="summary-rule">{selected.rule}</p>
            <p className="summary-desc">{selected.description}</p>
          </div>

          <div className="summary-card">
            <h2>Recent rounds</h2>
            {recent.length ? (
              <ul className="summary-recent-list">
                {recent.map((item) => (
                  <li key={item.id}>
                    <time dateTime={item.completedAt}>{formatRunDate(item.completedAt)}</time>
                    <span className="mono">{formatRunScore(item)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="summary-desc">Complete a round to save its score on this device.</p>
            )}
            <button type="button" className="summary-link" onClick={onOpenProgress}>
              View all in Progress →
            </button>
          </div>
        </section>
      )}

      <dialog
        ref={leaveDialogRef}
        className="progress-dialog progress-reset-dialog"
        aria-labelledby={leaveTitleId}
        aria-describedby={leaveDescId}
        onCancel={(event) => {
          event.preventDefault();
          setConfirmExit(false);
        }}
        onClose={() => setConfirmExit(false)}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const clickedOutside =
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom;
          if (event.target === event.currentTarget && clickedOutside) {
            setConfirmExit(false);
          }
        }}
      >
        <button
          type="button"
          className="progress-dialog-close"
          aria-label="Stay in active drill"
          onClick={() => setConfirmExit(false)}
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
            onClick={() => setConfirmExit(false)}
          >
            Stay in drill
          </button>
          <button type="button" className="btn btn-danger" onClick={exit}>
            Leave drill
          </button>
        </div>
      </dialog>
    </>
  );
}
