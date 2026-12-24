import type { Color, Controller, GameState, Placement } from '../engine/types';

/** One decision: the full state the mover faced (minus the display log) and
 *  the placement chosen. Enough to replay the game and re-ask the bot what it
 *  would have done in any position. */
export interface LoggedDecision {
  ply: number;
  color: Color;
  controller: Controller;
  state: Omit<GameState, 'log' | 'logSeq'>;
  placement: Placement;
  /** Wall-clock ms the mover took (bot thinking time or human deliberation). */
  ms: number;
}

export interface GameRecord {
  id: string;
  startedAt: string;
  endedAt: string | null;
  seats: Record<Color, Controller>;
  /** Which live bot played the 'value-net' seats, so logs stay interpretable after the bot changes. */
  bot: string;
  decisions: LoggedDecision[];
  winner: Color | null;
}

/** Name of the live bot, shown on the page and in the game logs. Change it
 *  whenever the network or the search changes. */
export const BOT_VERSION = 'td3';
export const LIVE_BOT_LABEL = `${BOT_VERSION} + beam-6 2-ply expectimax + rollouts(n42,s4,eps0.01)`;
const ENABLED_KEY = 'parcheesi-game-logging';
const STORE_KEY = 'parcheesi-game-logs';
const MAX_STORED_GAMES = 10;
/** A full game is ~330K characters of JSON, and Safari allows only ~5 MB of
 *  localStorage per site, so ten games could fill it — and then every other
 *  write (the win/loss record included) fails silently. Keep the stored logs
 *  well under that. */
const MAX_STORED_CHARS = 1_000_000;

function stripLog(state: GameState): Omit<GameState, 'log' | 'logSeq'> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { log, logSeq, ...rest } = state as GameState & { logSeq?: number };
  return structuredClone(rest);
}

/** Records games as they're played. Each update is saved to localStorage and,
 *  when running under the dev server, POSTed to /__gamelog, which writes
 *  game-logs/<id>.json in the repo (see vite.config.ts). */
export class GameLogger {
  private record: GameRecord | null = null;
  private turnStartedAt = Date.now();
  enabled: boolean;

  constructor() {
    this.enabled = this.loadEnabled();
  }

  private loadEnabled(): boolean {
    try {
      return localStorage.getItem(ENABLED_KEY) !== 'off';
    } catch {
      return true;
    }
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    try {
      localStorage.setItem(ENABLED_KEY, on ? 'on' : 'off');
    } catch {
      // storage unavailable — the setting just won't persist
    }
  }

  startGame(seats: Record<Color, Controller>) {
    const now = new Date();
    this.record = {
      id: now.toISOString().replace(/[:.]/g, '-'),
      startedAt: now.toISOString(),
      endedAt: null,
      seats,
      bot: LIVE_BOT_LABEL,
      decisions: [],
      winner: null,
    };
    this.turnStartedAt = Date.now();
  }

  /** Call when a mover starts deciding (so `ms` measures their thinking time). */
  markTurnStart() {
    this.turnStartedAt = Date.now();
  }

  recordDecision(before: GameState, placement: Placement, controller: Controller, after: GameState) {
    const r = this.record;
    if (!r || !this.enabled) return;
    r.decisions.push({
      ply: r.decisions.length,
      color: placement.pawn.color,
      controller,
      state: stripLog(before),
      placement: structuredClone(placement),
      ms: Date.now() - this.turnStartedAt,
    });
    if (after.winner) {
      r.winner = after.winner;
      r.endedAt = new Date().toISOString();
    }
    this.save();
  }

  private save() {
    const r = this.record;
    if (!r || r.decisions.length === 0) return;
    try {
      const all = this.storedGames().filter((g) => g.id !== r.id);
      all.push(r);
      while (all.length > MAX_STORED_GAMES) all.shift();
      let json = JSON.stringify(all);
      while (all.length > 1 && json.length > MAX_STORED_CHARS) {
        all.shift();
        json = JSON.stringify(all);
      }
      localStorage.setItem(STORE_KEY, json);
    } catch {
      // quota or storage unavailable — the dev-server copy (if any) still lands
    }
    if (import.meta.env?.DEV) {
      fetch('/__gamelog', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(r) }).catch(
        () => {},
      );
    }
  }

  /** Frees the space the stored logs take (used when a more important write,
   *  like the win/loss record, fails for lack of room). */
  clearStored() {
    try {
      localStorage.removeItem(STORE_KEY);
    } catch {
      // storage unavailable
    }
  }

  storedGames(): GameRecord[] {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]') as GameRecord[];
    } catch {
      return [];
    }
  }

  download() {
    const blob = new Blob([JSON.stringify(this.storedGames(), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `parcheesi-games-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}
