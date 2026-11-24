import type { GameState, Placement } from '../engine/types';
import { chooseGreedyPlacement } from './heuristic';

export type BotPolicy = (state: GameState, options: Placement[], rng: () => number) => Placement;

export const randomPolicy: BotPolicy = (_state, options, rng) => options[Math.floor(rng() * options.length)];

export const heuristicPolicy: BotPolicy = (state, options, rng) => chooseGreedyPlacement(state, options, rng);
