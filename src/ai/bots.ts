import type { GameState, Placement } from '../engine/types';

export type BotPolicy = (state: GameState, options: Placement[], rng: () => number) => Placement;

/** Uniformly random legal move: the opponent in scripts/benchmark-vs-random.ts. */
export const randomPolicy: BotPolicy = (_state, options, rng) => options[Math.floor(rng() * options.length)];
