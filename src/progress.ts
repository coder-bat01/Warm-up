import { DEFAULT_SETTINGS, type ArchivedAimProfile, type Mode, type RunConfig, type SessionResult, type Settings, type Speed, type TargetSize } from './types';

const STORAGE_KEY = 'warmup.sessions.v1';
const SETTINGS_KEY = 'warmup.settings.v1';
const HISTORY_LIMIT = 60;

interface StoredProgress {
  version: 1;
  recent: SessionResult[];
  best: SessionResult[];
}

type ScoringConfig = RunConfig | SessionResult;

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function count(value: unknown): value is number {
  return nonnegative(value) && Number.isSafeInteger(value);
}

function isDuration(value: unknown): value is Settings['duration'] {
  return value === 30 || value === 60;
}

function isTargetSize(value: unknown): value is TargetSize {
  return value === 'easy' || value === 'medium' || value === 'hard';
}

function isSpeed(value: unknown): value is Speed {
  return value === 'slow' || value === 'steady' || value === 'fast';
}

function isArchivedAimProfile(value: unknown): value is ArchivedAimProfile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const profile = value as Partial<ArchivedAimProfile>;
  if ((profile.game !== 'valorant' && profile.game !== 'cs2')
      || !nonnegative(profile.dpi) || profile.dpi < 100 || profile.dpi > 64000
      || !nonnegative(profile.sensitivity) || profile.sensitivity <= 0 || profile.sensitivity > 1000
      || !nonnegative(profile.cm360) || profile.cm360 < 0.1 || profile.cm360 > 100000
      || !nonnegative(profile.inputUnitsPerCm) || profile.inputUnitsPerCm <= 0 || profile.inputUnitsPerCm > 100000) return false;
  const recordedScale = 360 * 2.54 / (profile.dpi * profile.sensitivity * (profile.game === 'valorant' ? 0.07 : 0.022));
  return Math.abs(recordedScale - profile.cm360) <= recordedScale * 1e-9;
}

function isSession(value: unknown): value is SessionResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const session = value as Partial<SessionResult>;
  const settings = session.settings;
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return false;
  return typeof session.id === 'string' && session.id.length > 0
    && typeof session.mode === 'string' && ['reaction', 'target', 'flick', 'tracking'].includes(session.mode)
    && isDuration(settings.duration)
    && isTargetSize(settings.size)
    && isSpeed(settings.speed)
    && (session.reactionStyle === 'rounds' || session.reactionStyle === 'timed')
    && typeof session.guided === 'boolean'
    && typeof session.completedAt === 'string' && Number.isFinite(Date.parse(session.completedAt))
    && nonnegative(session.activeMs)
    && count(session.hits) && count(session.misses) && count(session.premature)
    && Array.isArray(session.reactionTimes) && session.reactionTimes.every(nonnegative)
    && nonnegative(session.averageHitMs)
    && nonnegative(session.trackingMs) && session.trackingMs <= session.activeMs
    && (session.aim === undefined || isArchivedAimProfile(session.aim));
}

function newestFirst(a: SessionResult, b: SessionResult): number {
  return Date.parse(b.completedAt) - Date.parse(a.completedAt);
}

function uniqueSessions(sessions: SessionResult[]): SessionResult[] {
  const seen = new Set<string>();
  return sessions.filter((session) => {
    if (seen.has(session.id)) return false;
    seen.add(session.id);
    return true;
  });
}

export function settingsKey(config: ScoringConfig): string {
  const { mode, settings, reactionStyle } = config;
  if (mode === 'reaction') {
    if ('guided' in config && config.guided) return 'reaction:timed:' + config.settings.duration;
    return reactionStyle === 'rounds' ? 'reaction:rounds' : `reaction:timed:${settings.duration}`;
  }
  const key = `${mode}:${settings.duration}:${settings.size}${mode === 'tracking' ? `:${settings.speed}` : ''}`;
  const archivedAim = 'aim' in config ? config.aim : undefined;
  if (!archivedAim) return key;
  return `${key}:aim:${archivedAim.game}:${archivedAim.dpi}:${archivedAim.sensitivity}:${archivedAim.inputUnitsPerCm}`;
}

export function scoreValue(result: SessionResult): number | null {
  switch (result.mode) {
    case 'reaction': {
      if (result.reactionTimes.length === 0) return null;
      const times = [...result.reactionTimes].sort((a, b) => a - b);
      const middle = Math.floor(times.length / 2);
      return times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
    }
    case 'flick':
      return result.hits > 0 ? result.averageHitMs : null;
    case 'target':
      return result.activeMs > 0 ? result.hits * 1000 / result.activeMs : null;
    case 'tracking':
      return result.activeMs > 0 ? Math.min(100, result.trackingMs / result.activeMs * 100) : null;
  }
}

export function isLowerBetter(mode: Mode): boolean {
  return mode === 'reaction' || mode === 'flick';
}

export function formatAccuracy(value: number): string {
  return `${value.toFixed(1)}%`;
}

export function metricName(mode: Mode): string {
  switch (mode) {
    case 'reaction': return 'Median reaction';
    case 'target': return 'Hits per second';
    case 'flick': return 'Average hit time';
    case 'tracking': return 'On-target coverage';
  }
}

export function scoreLabel(result: SessionResult): string {
  const score = scoreValue(result);
  if (score === null) return '—';
  if (result.mode === 'target') return `${score.toFixed(2)} hits/s`;
  if (result.mode === 'tracking') return `${score.toFixed(1)}%`;
  return `${Math.round(score)} ms`;
}

function isBetter(candidate: SessionResult, current: SessionResult): boolean {
  const next = scoreValue(candidate);
  const previous = scoreValue(current);
  if (next === null) return false;
  if (previous === null) return true;
  return isLowerBetter(candidate.mode) ? next < previous : next > previous;
}

export function getBest(sessions: SessionResult[], config: ScoringConfig): SessionResult | undefined {
  const key = settingsKey(config);
  let best: SessionResult | undefined;
  for (const session of sessions) {
    if (settingsKey(session) !== key || scoreValue(session) === null) continue;
    if (!best || isBetter(session, best)) best = session;
  }
  return best;
}

function collectBests(sessions: SessionResult[]): SessionResult[] {
  const best = new Map<string, SessionResult>();
  for (const session of sessions) {
    if (scoreValue(session) === null) continue;
    const key = settingsKey(session);
    const previous = best.get(key);
    if (!previous || isBetter(session, previous)) best.set(key, session);
  }
  return [...best.values()];
}

function parseStored(raw: string | null): StoredProgress {
  const empty: StoredProgress = { version: 1, recent: [], best: [] };
  if (!raw) return empty;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return empty;
    const value = parsed as Partial<StoredProgress>;
    if (value.version !== 1 || (!Array.isArray(value.recent) && !Array.isArray(value.best))) return empty;
    const recent = uniqueSessions((Array.isArray(value.recent) ? value.recent : []).filter(isSession))
      .sort(newestFirst)
      .slice(0, HISTORY_LIMIT);
    const rawBest = (Array.isArray(value.best) ? value.best : []).filter(isSession);
    const best = collectBests(uniqueSessions([...rawBest, ...recent]));
    return { version: 1, recent, best };
  } catch {
    return empty;
  }
}

export function readSessions(): SessionResult[] {
  try {
    const stored = parseStored(window.localStorage.getItem(STORAGE_KEY));
    return uniqueSessions([...stored.recent, ...stored.best]).sort(newestFirst);
  } catch {
    return [];
  }
}

export function saveSession(result: SessionResult): boolean {
  if (!isSession(result)) return false;
  try {
    const stored = parseStored(window.localStorage.getItem(STORAGE_KEY));
    const recent = uniqueSessions([result, ...stored.recent]).sort(newestFirst).slice(0, HISTORY_LIMIT);
    const best = collectBests(uniqueSessions([result, ...stored.best, ...stored.recent]));
    const next: StoredProgress = { version: 1, recent, best };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function clearSessions(): boolean {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function loadSettings(): Settings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { ...DEFAULT_SETTINGS };
    const value = parsed as Partial<Settings>;
    return {
      duration: isDuration(value.duration) ? value.duration : DEFAULT_SETTINGS.duration,
      size: isTargetSize(value.size) ? value.size : DEFAULT_SETTINGS.size,
      speed: isSpeed(value.speed) ? value.speed : DEFAULT_SETTINGS.speed,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors when localStorage is unavailable or full.
  }
}
