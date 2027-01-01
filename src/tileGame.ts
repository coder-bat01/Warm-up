import { PATTERN_COUNT, type TileEndReason, type TileMode, type TileRun, type TileSnapshot } from './tileTypes';
import type { Phase } from './types';

type Callbacks = {
  onUpdate(snapshot: TileSnapshot): void;
  onComplete(result: TileRun): void;
};
type CellState = 'white' | 'black' | 'cleared' | 'wrong';

const CELL_COUNT = 16;
const ALL_CELLS = 0xffff;
const PATTERN_MEMORIZE_MS = 1200;

function formatUuidV4(bytes: Uint8Array): string {
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`;
}

function createRunId(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return formatUuidV4(bytes);
    }
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return formatUuidV4(bytes);
}

/** Owns a reusable tile board and a clock that excludes paused time. */
export class TileGame {
  private readonly board: HTMLDivElement;
  private readonly cells: HTMLButtonElement[] = [];
  private readonly mode: TileMode;
  private readonly callbacks: Callbacks;
  private phase: Phase = 'countdown';
  private pausedPhase: 'countdown' | 'running' = 'countdown';
  private destroyed = false;
  private listening = false;
  private frameId = 0;
  private lastWall = performance.now();
  private lastUpdate = -Infinity;
  private countdownLeft = 3000;
  private elapsed = 0;
  private deadline: number;
  private taps = 0;
  private patterns = 0;
  private blackMask = 0;
  private clearedMask = 0;
  private patternStage: 'memorize' | 'recall' = 'memorize';
  private memorizeLeft = 0;

  constructor(container: HTMLElement, mode: TileMode, callbacks: Callbacks) {
    this.mode = mode;
    this.callbacks = callbacks;
    this.deadline = mode === 'frenzy' ? 30000 : mode === 'endurance' ? 10000 : Infinity;
    this.board = document.createElement('div');
    this.board.className = 'tile-board';
    this.board.setAttribute('role', 'group');
    this.board.setAttribute('aria-label', `${mode} tile board, 4 rows and 4 columns`);
    this.board.style.touchAction = 'none';
    this.board.style.userSelect = 'none';
    this.board.tabIndex = -1;
    this.board.dataset.phase = this.phase;
    for (let index = 0; index < CELL_COUNT; index++) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'tile-cell';
      cell.dataset.tileIndex = String(index);
      this.cells.push(cell);
      this.board.append(cell);
    }
    this.newBoard();
    container.append(this.board);
    this.board.addEventListener('pointerdown', this.onPointerDown);
    this.board.addEventListener('click', this.onClick);
    this.board.addEventListener('keydown', this.onKeyDown);
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('blur', this.onBlur);
    this.listening = true;
    this.lastWall = performance.now();
    if (document.hidden || !document.hasFocus()) {
      this.pause();
    } else {
      this.emit(true);
      this.scheduleFrame();
    }
  }

  pause(): void {
    if (!this.canRun()) return;
    this.advance(performance.now());
    if (!this.canRun()) return;
    this.pausedPhase = this.phase as 'countdown' | 'running';
    this.setPhase('paused');
    cancelAnimationFrame(this.frameId);
    this.frameId = 0;
    this.updateDisabled();
    this.emit(true);
  }

  resume(): void {
    if (this.destroyed || this.phase !== 'paused' || document.hidden) return;
    this.setPhase(this.pausedPhase);
    this.lastWall = performance.now();
    this.updateDisabled();
    this.emit(true);
    this.scheduleFrame();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.frameId);
    this.frameId = 0;
    this.removeListeners();
    this.updateDisabled();
    this.board.remove();
  }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.board.dataset.phase = phase;
  }

  private canRun(): boolean {
    return !this.destroyed && (this.phase === 'countdown' || this.phase === 'running');
  }

  private scheduleFrame(): void {
    if (this.frameId === 0 && this.canRun()) {
      this.frameId = requestAnimationFrame(this.frame);
    }
  }

  private readonly frame = (now: number): void => {
    this.frameId = 0;
    if (!this.canRun()) return;
    this.advance(now);
    if (!this.canRun()) return;
    this.emit(false);
    this.scheduleFrame();
  };

  private advance(now: number): void {
    if (!this.canRun() || now <= this.lastWall) return;
    let dt = now - this.lastWall;
    this.lastWall = now;
    let started = false;
    if (this.phase === 'countdown') {
      const prevCountdown = Math.ceil(this.countdownLeft / 1000);
      if (dt < this.countdownLeft) {
        this.countdownLeft -= dt;
        if (Math.ceil(this.countdownLeft / 1000) !== prevCountdown) {
          this.emit(true);
        }
        return;
      }
      dt -= this.countdownLeft;
      this.countdownLeft = 0;
      this.setPhase('running');
      started = true;
      this.updateDisabled();
    }
    if (this.mode === 'pattern' && this.patternStage === 'memorize') {
      if (dt < this.memorizeLeft) {
        this.memorizeLeft -= dt;
        if (started) this.emit(true);
        return;
      }
      dt -= this.memorizeLeft;
      this.memorizeLeft = 0;
      this.hidePatternBoard();
      started = true;
    }
    this.elapsed = Math.min(this.deadline, this.elapsed + dt);
    if (this.elapsed >= this.deadline) {
      this.complete('timeout');
      return;
    }
    if (started) this.emit(true);
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    const isAllowedPointer = event.pointerType === 'touch'
      ? event.button === 0 || event.button === -1
      : event.isPrimary && event.button === 0;
    if (!isAllowedPointer || this.destroyed || this.phase !== 'running') return;
    if (this.mode === 'pattern' && this.patternStage !== 'recall') return;
    const index = this.cellIndex(event.target);
    if (index === null) return;
    event.preventDefault();
    if (this.mode === 'pattern') {
      this.board.focus({ preventScroll: true });
    } else {
      this.cells[index].focus({ preventScroll: true });
    }
    this.activate(index);
  };

  private readonly onClick = (event: MouseEvent): void => {
    // Pointer activation is handled on press; native keyboard clicks have detail 0.
    if (event.detail !== 0 || this.destroyed || this.phase !== 'running') return;
    if (this.mode === 'pattern' && this.patternStage !== 'recall') return;
    const index = this.cellIndex(event.target);
    if (index !== null) this.activate(index);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.destroyed || this.phase !== 'running') return;
    if ((event.key === 'Enter' || event.key === ' ') && event.repeat) {
      event.preventDefault();
      return;
    }
    const current = this.cellIndex(event.target) ?? this.cellIndex(document.activeElement);
    const nextIndex = this.navigateCell(event.key, current);
    if (nextIndex === undefined) return;
    event.preventDefault();
    if (nextIndex !== null) {
      this.cells[nextIndex].focus({ preventScroll: true });
    }
  };

  private navigateCell(key: string, current: number | null): number | null | undefined {
    if (current === null) {
      switch (key) {
        case 'ArrowDown':
        case 'ArrowRight':
        case 'Home':
          return this.findFirstEnabled(0, 1);
        case 'ArrowUp':
        case 'ArrowLeft':
        case 'End':
          return this.findFirstEnabled(CELL_COUNT - 1, -1);
        default:
          return undefined;
      }
    }
    const row = Math.floor(current / 4);
    const col = current % 4;
    switch (key) {
      case 'ArrowUp': return this.findEnabledInDirection(row - 1, col, -1, 0);
      case 'ArrowDown': return this.findEnabledInDirection(row + 1, col, 1, 0);
      case 'ArrowLeft': return this.findEnabledInDirection(row, col - 1, 0, -1);
      case 'ArrowRight': return this.findEnabledInDirection(row, col + 1, 0, 1);
      case 'Home': return this.findEnabledInDirection(row, 0, 0, 1);
      case 'End': return this.findEnabledInDirection(row, 3, 0, -1);
      default: return undefined;
    }
  }

  private findFirstEnabled(start: number, step: 1 | -1): number | null {
    for (let i = start; i >= 0 && i < CELL_COUNT; i += step) {
      if (!this.cells[i].disabled) return i;
    }
    return null;
  }

  private findEnabledInDirection(startRow: number, startCol: number, dRow: number, dCol: number): number | null {
    for (let r = startRow, c = startCol; r >= 0 && r < 4 && c >= 0 && c < 4; r += dRow, c += dCol) {
      const index = r * 4 + c;
      if (!this.cells[index].disabled) return index;
    }
    return null;
  }

  private cellIndex(target: EventTarget | null): number | null {
    if (!(target instanceof HTMLButtonElement) || target.parentElement !== this.board) return null;
    const raw = target.dataset.tileIndex;
    if (raw === undefined || raw.trim() === '') return null;
    const index = Number(raw);
    return Number.isInteger(index) && index >= 0 && index < CELL_COUNT ? index : null;
  }

  private findNextEnabledCell(startIndex: number): number | null {
    for (let offset = 0; offset < CELL_COUNT; offset++) {
      const candidate = (startIndex + offset) % CELL_COUNT;
      if ((this.clearedMask & (1 << candidate)) === 0) return candidate;
    }
    return null;
  }

  private activate(index: number): void {
    // In particular, a 40th Endurance tap at the deadline cannot buy more time.
    this.advance(performance.now());
    if (this.destroyed || this.phase !== 'running') return;
    if (this.mode === 'pattern' && this.patternStage !== 'recall') return;
    const bit = 1 << index;
    if ((this.clearedMask & bit) !== 0) return;
    if ((this.blackMask & bit) === 0) {
      this.paintCell(index, 'wrong');
      if (this.mode === 'pattern') {
        for (let i = 0; i < CELL_COUNT; i++) {
          if ((this.blackMask & (1 << i)) !== 0) this.paintCell(i, 'black');
        }
      }
      this.complete('white');
      return;
    }

    this.taps++;
    if (this.mode === 'pattern') {
      this.blackMask &= ~bit;
      this.clearedMask |= bit;
      const wasCellFocused = document.activeElement === this.cells[index];
      if (wasCellFocused) {
        const nextCell = this.findNextEnabledCell(index + 1);
        if (nextCell !== null) {
          this.cells[nextCell].focus({ preventScroll: true });
        } else {
          this.board.focus({ preventScroll: true });
        }
      }
      this.paintCell(index, 'cleared');
      if (this.blackMask === 0) {
        this.patterns++;
        if (this.patterns === PATTERN_COUNT) {
          this.complete('complete');
          return;
        }
        this.newBoard();
        if (wasCellFocused) {
          this.board.focus({ preventScroll: true });
        }
      }
    } else {
      // Select before removing the tapped black tile, so it cannot replace itself.
      const replacement = this.randomCell(ALL_CELLS & ~this.blackMask, CELL_COUNT - 3);
      this.blackMask = (this.blackMask & ~bit) | (1 << replacement);
      this.paintCell(index, 'white');
      this.paintCell(replacement, 'black');
      if (this.mode === 'endurance' && this.taps % 40 === 0) this.deadline += 10000;
    }
    this.emit(true);
  }

  private newBoard(): void {
    this.blackMask = 0;
    this.clearedMask = 0;
    const blackCount = this.mode === 'pattern' ? 4 : 3;
    for (let count = 0; count < blackCount; count++) {
      const index = this.randomCell(ALL_CELLS & ~this.blackMask, CELL_COUNT - count);
      this.blackMask |= 1 << index;
    }
    if (this.mode === 'pattern') {
      this.patternStage = 'memorize';
      this.memorizeLeft = PATTERN_MEMORIZE_MS;
      this.board.dataset.patternStage = 'memorize';
    }
    for (let index = 0; index < CELL_COUNT; index++) {
      this.paintCell(index, (this.blackMask & (1 << index)) !== 0 ? 'black' : 'white');
    }
    this.updateDisabled();
  }

  private hidePatternBoard(): void {
    this.patternStage = 'recall';
    this.board.dataset.patternStage = 'recall';
    for (let index = 0; index < CELL_COUNT; index++) {
      if ((this.clearedMask & (1 << index)) === 0) {
        this.paintCell(index, 'white', true);
      }
    }
    this.updateDisabled();
  }

  private randomCell(mask: number, count: number): number {
    let choice = Math.floor(Math.random() * count);
    for (let index = 0; index < CELL_COUNT; index++) {
      if ((mask & (1 << index)) === 0) continue;
      if (choice === 0) return index;
      choice--;
    }
    throw new Error('Tile selection mask does not match its cell count.');
  }

  private paintCell(index: number, state: CellState, hiddenAnswer = false): void {
    const cell = this.cells[index];
    cell.dataset.state = state;
    cell.textContent = state === 'cleared' ? '✓' : '';
    const color = hiddenAnswer
      ? 'Hidden'
      : state === 'cleared' ? 'Cleared black' : state === 'wrong' ? 'Wrong white' : state === 'black' ? 'Black' : 'White';
    cell.setAttribute('aria-label', `${color} tile, row ${Math.floor(index / 4) + 1}, column ${index % 4 + 1}`);
    const locked = this.mode === 'pattern' && this.patternStage === 'memorize';
    cell.disabled = this.destroyed || this.phase !== 'running' || state === 'cleared' || locked;
  }

  private updateDisabled(): void {
    const locked = this.mode === 'pattern' && this.patternStage === 'memorize';
    for (let index = 0; index < CELL_COUNT; index++) {
      this.cells[index].disabled = this.destroyed || this.phase !== 'running' || (this.clearedMask & (1 << index)) !== 0 || locked;
    }
  }

  private readonly onVisibility = (): void => {
    if (document.hidden) this.pause();
  };

  private readonly onBlur = (): void => {
    this.pause();
  };

  private removeListeners(): void {
    if (!this.listening) return;
    this.listening = false;
    this.board.removeEventListener('pointerdown', this.onPointerDown);
    this.board.removeEventListener('click', this.onClick);
    this.board.removeEventListener('keydown', this.onKeyDown);
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('blur', this.onBlur);
  }

  private emit(force: boolean): void {
    if (this.destroyed) return;
    if (!force && this.lastWall - this.lastUpdate < 100) return;
    this.lastUpdate = this.lastWall;
    this.callbacks.onUpdate({
      phase: this.phase,
      countdown: Math.ceil(this.countdownLeft / 1000),
      elapsedMs: this.elapsed,
      remainingMs: this.mode === 'pattern' ? 0 : Math.max(0, this.deadline - this.elapsed),
      taps: this.taps,
      patterns: this.patterns,
      ...(this.mode === 'pattern' ? { patternStage: this.patternStage } : {}),
    });
  }

  private complete(reason: TileEndReason): void {
    if (this.destroyed || this.phase === 'completed') return;
    this.setPhase('completed');
    cancelAnimationFrame(this.frameId);
    this.frameId = 0;
    this.removeListeners();
    this.updateDisabled();
    const result: TileRun = {
      id: createRunId(),
      mode: this.mode,
      completedAt: new Date().toISOString(),
      activeMs: this.elapsed,
      taps: this.taps,
      patterns: this.patterns,
      reason,
    };
    this.emit(true);
    this.callbacks.onComplete(result);
  }
}
