import type { Color, Controller, GameState } from './types';
import { COLORS, YARD } from './types';
import type { Rng } from './turn';
import { startGame } from './turn';

export interface SeatConfig {
  color: Color;
  controller: Controller;
}

export function createInitialState(seats: SeatConfig[]): GameState {
  const players = {} as GameState['players'];
  for (const c of COLORS) {
    const seat = seats.find((s) => s.color === c);
    players[c] = {
      color: c,
      controller: seat?.controller ?? 'random',
      pawns: [YARD, YARD, YARD, YARD],
    };
  }
  return {
    players,
    order: seats.map((s) => s.color),
    turnIndex: 0,
    diceQueue: [],
    lastRoll: [],
    doubleStreak: 0,
    bonusMoves: [],
    lastBlockadeBreakTo: null,
    winner: null,
    log: [],
    logSeq: 0,
  };
}

export function newGame(seats: SeatConfig[], rng: Rng): GameState {
  return startGame(createInitialState(seats), rng);
}

export function currentColor(state: GameState): Color {
  return state.order[state.turnIndex];
}
