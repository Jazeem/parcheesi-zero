import type { Color, Controller, GameState, Placement } from '../engine/types';
import { COLORS, HOME } from '../engine/types';
import { createInitialState, currentColor } from '../engine/game';
import {
  rollForGameStart,
  applyPlacementBookkeeping,
  settleSteps,
  getMoveOptions,
} from '../engine/turn';
import { requestAiMove } from '../ai/client';
import type { BoardHandles } from './render';
import { buildBoard } from './render';
import type { Cell } from './layout';
import { cellFor, computeStackSlots } from './layout';
import { GameLogger } from './game-logger';

const COLOR_LABEL: Record<Color, string> = { red: 'Red', blue: 'Blue', yellow: 'Yellow', green: 'Green' };

export interface AppOptions {
  boardContainer: HTMLElement;
  logContainer: HTMLElement;
  statusContainer: HTMLElement;
  streakContainer: HTMLElement;
  newGameButton: HTMLButtonElement;
  seatSelects: Partial<Record<Color, HTMLSelectElement>>;
  /** Optional "Log games" checkbox and "Download logs" button (see game-logger.ts). */
  logToggle?: HTMLInputElement;
  downloadLogsButton?: HTMLButtonElement;
  /** How long to pause on a forfeited turn/bonus move so it's easy to follow,
   *  instead of the whole chain resolving instantly. Defaults to 2s; tests
   *  override this to 0 so they stay fast and deterministic. */
  forfeitPauseMs?: number;
  /** Minimum time each bot move takes on screen, so a phone user can follow
   *  three bots moving in a row. Defaults to 450ms; tests pass 0. */
  aiMinMoveMs?: number;
}

function browserRng() {
  return Math.random();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class App {
  private state: GameState;
  private board: BoardHandles;
  private selectedPawn: { color: Color; index: number } | null = null;
  private pendingOptions: Placement[] = [];
  private aiThinking = false;
  private opts: AppOptions;
  /** state.logSeq as of the last flush — logSeq (unlike log.length) only ever
   *  grows, even once state.log itself starts dropping its oldest entries, so
   *  this tells flushEngineLog exactly which entries in the current (possibly
   *  truncated) log array are still new to the DOM. */
  private shownLogSeq = 0;
  /** Bumped by every new top-level action (new game, a placement) so a stale
   *  in-flight animation or AI timeout from a superseded flow can detect it's
   *  no longer current and stop touching state. */
  private generation = 0;
  /** The currently in-flight settleAnimated() call, if any — awaiting this
   *  (via whenIdle()) lets a caller (tests, mainly) know all pending DOM
   *  updates and timers from it have finished. */
  private pendingSettle: Promise<void> = Promise.resolve();
  /** The human's all-time record against the bots, persisted across reloads in
   *  localStorage. Untouched when no seat is human (spectator mode). */
  private wins = 0;
  private losses = 0;
  /** Guards maybeHandleGameEnd() from double-counting: render() runs many
   *  times while this.state.winner stays set (every subsequent render of the
   *  finished game), but a game's outcome must only ever update the streak
   *  once. Reset whenever a fresh game starts. */
  private gameEndCounted = false;
  private static readonly RECORD_KEY = 'parcheesi-record';
  /** Records every decision (state + placement) for later analysis. */
  readonly gameLogger = new GameLogger();

  constructor(opts: AppOptions) {
    this.opts = opts;
    this.board = buildBoard(opts.boardContainer, (c, i) => this.onPawnClick(c, i));
    this.board.setCellClickHandler((cell) => this.onCellClick(cell));
    this.board.setTapHandler((pos) => this.onTap(pos));
    opts.newGameButton.addEventListener('click', () => {
      const inProgress = !this.state.winner && this.state.players.red.pawns.some((r) => r >= 0);
      if (inProgress && !confirm('Abandon this game and start a new one?')) return;
      this.newGame();
    });
    this.loadRecord();
    // Keep the shown record current when another tab updates it, or when
    // Safari restores this page from its back/forward cache.
    const refreshRecord = () => {
      this.loadRecord();
      this.renderStreak();
    };
    window.addEventListener('storage', (e) => {
      if (e.key === App.RECORD_KEY || e.key === null) refreshRecord();
    });
    window.addEventListener('pageshow', refreshRecord);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshRecord();
    });
    if (opts.logToggle) {
      opts.logToggle.checked = this.gameLogger.enabled;
      opts.logToggle.addEventListener('change', () => this.gameLogger.setEnabled(opts.logToggle!.checked));
    }
    opts.downloadLogsButton?.addEventListener('click', () => this.gameLogger.download());
    this.gameLogger.startGame(this.seatControllers());
    this.state = this.rolledFreshState();
    this.flushEngineLog();
    this.render();
    this.pendingSettle = this.settleAnimated(this.state);
  }

  private loadRecord() {
    try {
      const r = JSON.parse(localStorage.getItem(App.RECORD_KEY) ?? '{}') as { wins?: number; losses?: number };
      const ok = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);
      this.wins = ok(r.wins);
      this.losses = ok(r.losses);
    } catch {
      this.wins = 0;
      this.losses = 0;
    }
  }

  private saveRecord() {
    const value = JSON.stringify({ wins: this.wins, losses: this.losses });
    try {
      localStorage.setItem(App.RECORD_KEY, value);
    } catch {
      // Most likely storage is full (the game logs are the big item): drop
      // them and try again — the record matters more.
      this.gameLogger.clearStored();
      try {
        localStorage.setItem(App.RECORD_KEY, value);
      } catch {
        // Private browsing / storage disabled — the record just won't persist across reloads.
      }
    }
  }

  private maybeHandleGameEnd() {
    if (!this.state.winner || this.gameEndCounted) return;
    this.gameEndCounted = true;
    const winner = this.state.winner;
    const humanColors = COLORS.filter((c) => this.state.players[c].controller === 'human');
    this.board.celebrate(winner);
    if (humanColors.length === 0) return;
    // Re-read first: another tab may have recorded games since this page
    // loaded, and saving this page's stale copy would roll the count back.
    this.loadRecord();
    if (humanColors.includes(winner)) this.wins++;
    else this.losses++;
    this.saveRecord();
  }

  private renderStreak() {
    this.opts.streakContainer.textContent = `Won ${this.wins} · Lost ${this.losses}`;
  }

  /** Resolves once any in-flight settling (forfeited turns being animated
   *  through) has finished. Mainly for tests, so they don't leave a pending
   *  timer running past the test's lifetime. */
  async whenIdle(): Promise<void> {
    await this.pendingSettle;
  }

  private seatControllers(): Record<Color, Controller> {
    const out = {} as Record<Color, Controller>;
    for (const c of COLORS) {
      const sel = this.opts.seatSelects[c];
      // Without a seat menu, Red is the human and everyone else is the live bot.
      out[c] = (sel?.value as Controller) ?? (c === 'red' ? 'human' : 'ai');
    }
    return out;
  }

  /** Builds a fresh game and performs just the very first roll — settling
   *  toward an actionable player happens separately, animated. */
  private rolledFreshState(): GameState {
    const controllers = this.seatControllers();
    const seats = COLORS.map((c) => ({ color: c, controller: controllers[c] }));
    return rollForGameStart(createInitialState(seats), browserRng);
  }

  newGame() {
    this.generation++;
    this.selectedPawn = null;
    this.pendingOptions = [];
    this.aiThinking = false;
    this.gameEndCounted = false;
    this.opts.logContainer.innerHTML = '';
    this.shownLogSeq = 0;
    this.board.setLastMove(null);
    this.board.celebrate(null);
    this.gameLogger.startGame(this.seatControllers());
    this.state = this.rolledFreshState();
    this.flushEngineLog();
    this.render();
    this.pendingSettle = this.settleAnimated(this.state);
  }

  private log(msg: string) {
    const div = document.createElement('div');
    div.className = 'log-entry';
    div.textContent = msg;
    this.opts.logContainer.prepend(div);
    while (this.opts.logContainer.childElementCount > 60) {
      this.opts.logContainer.lastChild?.remove();
    }
  }

  /** Surfaces any new entries the engine appended to state.log (e.g. forfeited
   *  turns while settling to the next actionable player) that the DOM log
   *  doesn't know about yet — including ones that happened before the very
   *  first move of a new game, like red failing to roll a usable hand.
   *  state.log itself is capped (see engine/turn.ts's LOG_CAP) and drops its
   *  oldest entries once full, so this can't just track a plain index into
   *  it — logSeq (which only ever grows) is what tells it which of the
   *  currently-retained entries are actually new. */
  private flushEngineLog() {
    const firstKeptSeq = this.state.logSeq - this.state.log.length + 1;
    const startIdx = Math.max(0, this.shownLogSeq - firstKeptSeq + 1);
    for (let i = startIdx; i < this.state.log.length; i++) {
      this.log(this.state.log[i]);
    }
    this.shownLogSeq = this.state.logSeq;
  }

  /** Steps through settling one forfeit at a time, rendering and pausing
   *  briefly whenever a turn or bonus move was actually forfeited, so it's
   *  easy to follow why play moved on — instead of jumping straight to
   *  wherever a chain of forfeits happens to land. Bails out immediately if
   *  a newer game/placement has superseded this one. */
  private async settleAnimated(fromState: GameState): Promise<void> {
    const myGeneration = this.generation;
    const pauseMs = this.opts.forfeitPauseMs ?? 2000;
    // logSeq, not log.length: the log is capped, so late in a game its length
    // stops growing and forfeits would flash past without a pause.
    let prevLogSeq = fromState.logSeq;

    for (const step of settleSteps(fromState, browserRng)) {
      if (this.generation !== myGeneration) return;
      this.state = step;
      this.flushEngineLog();
      this.render();

      const forfeited = step.logSeq > prevLogSeq;
      prevLogSeq = step.logSeq;
      if (forfeited) await sleep(pauseMs);
      if (this.generation !== myGeneration) return;
    }

    this.maybeRunAiTurn();
  }

  private render() {
    this.maybeHandleGameEnd();
    this.renderStreak();
    const allPawns = COLORS.flatMap((c) => this.state.players[c].pawns.map((r, i) => ({ color: c, index: i, r })));
    const stackSlots = computeStackSlots(allPawns);
    for (const c of COLORS) {
      this.state.players[c].pawns.forEach((r, i) =>
        this.board.setPawnPosition(c, i, r, stackSlots.get(`${c}:${i}`)),
      );
    }
    this.board.setActiveYard(this.state.winner ? null : currentColor(this.state));
    for (const c of COLORS) {
      this.board.setHomeCount(c, this.state.players[c].pawns.filter((r) => r === HOME).length);
    }
    this.renderDice();
    this.renderStatus();
    this.renderSelectable();
  }

  private renderDice() {
    const overlay = this.board.diceOverlayEl;
    overlay.innerHTML = '';

    // Show each rolled die once, dimmed once it's been used (no longer in the queue).
    const remaining = [...this.state.diceQueue];
    for (const d of this.state.lastRoll) {
      const die = document.createElement('div');
      const idx = remaining.indexOf(d);
      const used = idx === -1;
      if (!used) remaining.splice(idx, 1);
      die.className = used ? 'die die-used' : 'die';
      die.title = used ? 'already used' : 'still available';
      die.textContent = String(d);
      overlay.appendChild(die);
    }

    // A pending bonus move (from a capture or reaching home) must be played
    // before any leftover die above, so call it out distinctly.
    for (const bonus of this.state.bonusMoves) {
      const chip = document.createElement('div');
      chip.className = 'die bonus-chip';
      chip.title = 'bonus move — must be played next';
      chip.textContent = `+${bonus}`;
      overlay.appendChild(chip);
    }
  }

  private renderStatus() {
    const el = this.opts.statusContainer;
    if (this.state.winner) {
      el.textContent = `${COLOR_LABEL[this.state.winner]} wins!`;
      el.className = `status winner-${this.state.winner}`;
      return;
    }
    const color = currentColor(this.state);
    const controller = this.state.players[color].controller;
    const hasPendingDecision = this.state.bonusMoves.length > 0 || this.state.diceQueue.length > 0;
    el.textContent = this.aiThinking
      ? `${COLOR_LABEL[color]} is thinking...`
      : controller === 'human' && hasPendingDecision
        ? `Your turn (${COLOR_LABEL[color]}) — pick a pawn`
        : `${COLOR_LABEL[color]}'s turn`;
    el.className = `status turn-${color}`;
  }

  private renderSelectable() {
    this.board.clearPawnStates();
    this.board.clearDestinationHighlights();
    if (this.state.winner || this.aiThinking) return;
    const color = currentColor(this.state);
    if (this.state.players[color].controller !== 'human') return;
    if (this.state.diceQueue.length === 0 && this.state.bonusMoves.length === 0) return;

    const options = getMoveOptions(this.state);
    const movable = new Set(options.map((o) => o.pawn.index));
    for (const idx of movable) this.board.setPawnMovable(color, idx, true);

    if (this.selectedPawn && this.selectedPawn.color === color) {
      const myOptions = options.filter((o) => o.pawn.index === this.selectedPawn!.index);
      this.pendingOptions = myOptions;
      this.board.setPawnSelected(color, this.selectedPawn.index, true);
      for (const opt of myOptions) {
        this.board.highlightDestination(cellFor(color, opt.to, opt.pawn.index), true);
      }
    } else {
      this.pendingOptions = [];
    }
  }

  private onPawnClick(color: Color, index: number) {
    if (this.state.winner || this.aiThinking) return;

    // A pending move's destination cell is often occupied by a pawn already
    // (an opponent to capture, or one of the mover's own forming a blockade)
    // — that pawn sits on top of the cell and would otherwise swallow the
    // click entirely, so check it against the pending options first, the
    // same way a click on the (empty) cell itself would be.
    if (this.pendingOptions.length > 0) {
      const r = this.state.players[color].pawns[index];
      const cell = cellFor(color, r, index);
      const match = this.pendingOptions.find((opt) => {
        const dest = cellFor(opt.pawn.color, opt.to, opt.pawn.index);
        return dest.row === cell.row && dest.col === cell.col;
      });
      if (match) {
        this.applyPlacement(match);
        return;
      }
    }

    const current = currentColor(this.state);
    if (color !== current || this.state.players[color].controller !== 'human') return;
    const options = getMoveOptions(this.state);

    if (this.selectedPawn && this.selectedPawn.color === color && this.selectedPawn.index === index) {
      this.selectedPawn = null;
      this.pendingOptions = [];
      this.renderSelectable();
      return;
    }

    const optionsForPawn = options.filter((o) => o.pawn.index === index);
    if (optionsForPawn.length === 0) return;

    if (optionsForPawn.length === 1) {
      this.applyPlacement(optionsForPawn[0]);
      return;
    }
    this.selectedPawn = { color, index };
    this.renderSelectable();
  }

  /** Resolves a tap to the nearest thing it could mean — a highlighted
   *  destination of the selected pawn, or one of your movable pawns — so a
   *  slightly-off tap on a small phone board still works. */
  private onTap(pos: { row: number; col: number }): boolean {
    if (this.state.winner || this.aiThinking) return true;
    const color = currentColor(this.state);
    if (this.state.players[color].controller !== 'human') return true;
    if (this.state.diceQueue.length === 0 && this.state.bonusMoves.length === 0) return true;

    const REACH = 1.4; // cells
    const dist = (c: Cell) => Math.hypot(c.row + 0.5 - pos.row, c.col + 0.5 - pos.col);

    let bestDest: { d: number; opt: Placement } | null = null;
    for (const opt of this.pendingOptions) {
      const d = dist(cellFor(opt.pawn.color, opt.to, opt.pawn.index)) - 0.2; // destinations win near-ties
      if (d <= REACH && (!bestDest || d < bestDest.d)) bestDest = { d, opt };
    }
    let bestPawn: { d: number; index: number } | null = null;
    const movable = new Set(getMoveOptions(this.state).map((o) => o.pawn.index));
    for (const index of movable) {
      const d = dist(cellFor(color, this.state.players[color].pawns[index], index));
      if (d <= REACH && (!bestPawn || d < bestPawn.d)) bestPawn = { d, index };
    }

    if (bestDest && (!bestPawn || bestDest.d <= bestPawn.d)) {
      this.applyPlacement(bestDest.opt);
    } else if (bestPawn) {
      this.onPawnClick(color, bestPawn.index);
    } else {
      this.selectedPawn = null;
      this.pendingOptions = [];
      this.renderSelectable();
    }
    return true;
  }

  private markLastMove(p: Placement) {
    this.board.setLastMove(cellFor(p.pawn.color, p.to, p.pawn.index), p.pawn.color);
  }

  private onCellClick(cell: Cell) {
    if (this.pendingOptions.length === 0) {
      return;
    }
    const match = this.pendingOptions.find((opt) => {
      const dest = cellFor(opt.pawn.color, opt.to, opt.pawn.index);
      return dest.row === cell.row && dest.col === cell.col;
    });
    if (match) {
      this.applyPlacement(match);
      return;
    }
    this.selectedPawn = null;
    this.pendingOptions = [];
    this.renderSelectable();
  }

  private applyPlacement(placement: Placement) {
    this.generation++;
    this.selectedPawn = null;
    this.pendingOptions = [];
    const afterMove = applyPlacementBookkeeping(this.state, placement);
    this.gameLogger.recordDecision(this.state, placement, 'human', afterMove);
    this.state = afterMove;
    this.markLastMove(placement);
    this.log(this.describe(placement));
    this.flushEngineLog();
    this.render();
    if (afterMove.winner) return;
    this.pendingSettle = this.settleAnimated(afterMove);
  }

  private describe(p: Placement): string {
    const label = COLOR_LABEL[p.pawn.color];
    if (p.leavesYard) return `${label} brings a pawn out to start.`;
    const base = `${label} moves pawn ${p.pawn.index + 1} (${p.from} → ${p.to}).`;
    const extra = [
      p.captures.length ? `captures ${p.captures.map((c) => COLOR_LABEL[c.color]).join(', ')}!` : '',
      p.reachesHome ? 'reaches home!' : '',
      p.formsBlockade ? 'forms a blockade.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    return extra ? `${base} ${extra}` : base;
  }

  private maybeRunAiTurn() {
    if (this.state.winner) return;
    const color = currentColor(this.state);
    const controller = this.state.players[color].controller;
    this.gameLogger.markTurnStart();
    if (controller === 'human') {
      this.renderSelectable();
      return;
    }
    const myGeneration = this.generation;
    this.aiThinking = true;
    this.renderStatus();
    this.renderSelectable();

    setTimeout(async () => {
      if (this.generation !== myGeneration) return;
      const startedAt = Date.now();
      // The live bot (LIVE_EXPECTIMAX_CONFIG) runs in a web worker.
      const placement: Placement = await requestAiMove(this.state);
      if (this.generation !== myGeneration) return;
      const minMs = this.opts.aiMinMoveMs ?? 450;
      const wait = minMs - (Date.now() - startedAt);
      if (wait > 0) await sleep(wait);
      if (this.generation !== myGeneration) return;

      const afterMove = applyPlacementBookkeeping(this.state, placement);
      this.gameLogger.recordDecision(this.state, placement, controller, afterMove);
      this.state = afterMove;
      this.markLastMove(placement);
      this.log(this.describe(placement));
      this.flushEngineLog();
      this.aiThinking = false;
      this.render();
      if (afterMove.winner) return;
      this.pendingSettle = this.settleAnimated(afterMove);
    }, 150);
  }
}
