import type { Color, Controller, GameState, Placement } from '../engine/types';
import { COLORS } from '../engine/types';
import { createInitialState, currentColor } from '../engine/game';
import { startGame, applyTurnPlacement, getMoveOptions } from '../engine/turn';
import { randomPolicy, heuristicPolicy } from '../ai/bots';
import { requestAiMove } from '../ai/client';
import type { BoardHandles } from './render';
import { buildBoard } from './render';
import type { Cell } from './layout';
import { cellFor } from './layout';

const COLOR_LABEL: Record<Color, string> = { red: 'Red', blue: 'Blue', yellow: 'Yellow', green: 'Green' };

export interface AppOptions {
  boardContainer: HTMLElement;
  logContainer: HTMLElement;
  statusContainer: HTMLElement;
  diceContainer: HTMLElement;
  newGameButton: HTMLButtonElement;
  seatSelects: Partial<Record<Color, HTMLSelectElement>>;
}

function browserRng() {
  return Math.random();
}

export class App {
  private state: GameState;
  private board: BoardHandles;
  private selectedPawn: { color: Color; index: number } | null = null;
  private pendingOptions: Placement[] = [];
  private aiThinking = false;
  private opts: AppOptions;

  constructor(opts: AppOptions) {
    this.opts = opts;
    this.board = buildBoard(opts.boardContainer, (c, i) => this.onPawnClick(c, i));
    this.board.setCellClickHandler((cell) => this.onCellClick(cell));
    this.state = this.freshState();
    opts.newGameButton.addEventListener('click', () => this.newGame());
    this.render();
    this.maybeRunAiTurn();
  }

  private seatControllers(): Record<Color, Controller> {
    const out = {} as Record<Color, Controller>;
    for (const c of COLORS) {
      const sel = this.opts.seatSelects[c];
      out[c] = (sel?.value as Controller) ?? 'ai';
    }
    return out;
  }

  private freshState(): GameState {
    const controllers = this.seatControllers();
    const seats = COLORS.map((c) => ({ color: c, controller: controllers[c] }));
    return startGame(createInitialState(seats), browserRng);
  }

  newGame() {
    this.selectedPawn = null;
    this.pendingOptions = [];
    this.aiThinking = false;
    this.opts.logContainer.innerHTML = '';
    this.state = this.freshState();
    this.render();
    this.maybeRunAiTurn();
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

  private render() {
    for (const c of COLORS) {
      this.state.players[c].pawns.forEach((r, i) => this.board.setPawnPosition(c, i, r));
    }
    this.renderDice();
    this.renderStatus();
    this.renderSelectable();
  }

  private renderDice() {
    this.opts.diceContainer.innerHTML = '';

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
      this.opts.diceContainer.appendChild(die);
    }

    // A pending bonus move (from a capture or reaching home) must be played
    // before any leftover die above, so call it out distinctly.
    for (const bonus of this.state.bonusMoves) {
      const chip = document.createElement('div');
      chip.className = 'die bonus-chip';
      chip.title = 'bonus move — must be played next';
      chip.textContent = `+${bonus}`;
      this.opts.diceContainer.appendChild(chip);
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
    el.textContent = this.aiThinking
      ? `${COLOR_LABEL[color]} is thinking...`
      : controller === 'human'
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
    if (this.state.diceQueue.length === 0) return;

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
    this.selectedPawn = null;
    this.pendingOptions = [];
    this.state = applyTurnPlacement(this.state, placement, browserRng);
    this.log(this.describe(placement));
    this.render();
    this.maybeRunAiTurn();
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
    if (controller === 'human') {
      this.renderSelectable();
      return;
    }
    this.aiThinking = true;
    this.renderStatus();
    this.renderSelectable();

    setTimeout(async () => {
      const options = getMoveOptions(this.state);
      let placement: Placement;
      if (controller === 'random') {
        placement = randomPolicy(this.state, options, browserRng);
      } else if (controller === 'heuristic') {
        placement = heuristicPolicy(this.state, options, browserRng);
      } else {
        placement = await requestAiMove(this.state);
      }
      this.state = applyTurnPlacement(this.state, placement, browserRng);
      this.log(this.describe(placement));
      this.aiThinking = false;
      this.render();
      this.maybeRunAiTurn();
    }, 150);
  }
}
