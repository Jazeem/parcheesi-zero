/**
 * Benchmarks red playing WITHOUT any search at all — one-ply value-net-greedy
 * (makeValueGreedyPolicy, reading the LIVE, current src/ai/value-net-weights.json)
 * — against the same 3 fixed, frozen-value-net-greedy opponents used by
 * benchmark-redlearner.ts (src/ai/value-net-weights-frozen-opponent.json,
 * never retrained).
 *
 * This isolates the net's own quality from the MCTS search apparatus:
 * benchmark-redlearner.ts always wraps red's net in RANDOM_VALUE_MCTS_CONFIG
 * (long random-rollout tree search, value net only as the leaf-eval
 * fallback), so a win-rate change there can come from either a better net OR
 * search doing more of the work. Here there is no search — every decision is
 * a direct one-ply valueOf(after-move checkpoint) comparison, same mechanism
 * the frozen opponents already use. A win rate at or below the frozen
 * opponents' own ~50% baseline would mean the net carries little edge on its
 * own, with the earlier (MCTS-wrapped) win rates attributable mostly to
 * search rather than net quality.
 *
 * Independent-sample win rate (not CRN-paired), matching benchmark-redlearner.ts.
 *
 * Usage: tsx scripts/benchmark-redlearner-oneply.ts <gameCount> <seedOffset> [epsilon] [liveWeightsPath]
 */
import { createInitialState } from '../src/engine/game';
import { applyPlacementBookkeeping, getMoveOptions, settleUntilActionable, startGame } from '../src/engine/turn';
import type { Rng } from '../src/engine/turn';
import type { Color } from '../src/engine/types';
import { COLORS } from '../src/engine/types';
import { mulberry32 } from '../src/engine/rng';
import type { BotPolicy } from '../src/ai/bots';
import { loadValueFn } from './load-value-fn';
import { makeValueGreedyPolicy } from '../src/ai/value-greedy';

const gameCount = Number(process.argv[2] ?? 25);
const seedOffset = Number(process.argv[3] ?? 0);
const epsilon = Number(process.argv[4] ?? 0);
const liveWeightsPath = process.argv[5] ?? 'src/ai/value-net-weights.json';

const liveValueOf = loadValueFn(liveWeightsPath);
const redPolicy: BotPolicy = makeValueGreedyPolicy(liveValueOf, epsilon);

// FROZEN_PATH (env): opponent net for the other 3 seats (default: the frozen-opponent file).
const frozenValueOf = loadValueFn(process.env.FROZEN_PATH ?? 'src/ai/value-net-weights-frozen-opponent.json');
const frozenPolicy = makeValueGreedyPolicy(frozenValueOf);

console.log(`Red: one-ply value-greedy (no search), epsilon=${epsilon}, live weights.`);

function playGame(diceRng: Rng, decisionRng: Rng): Color | null {
  const seats = COLORS.map((c) => ({ color: c, controller: 'ai' as const }));
  const seatPolicies: Record<Color, BotPolicy> = { red: redPolicy, blue: frozenPolicy, yellow: frozenPolicy, green: frozenPolicy };
  let state = startGame(createInitialState(seats), diceRng);
  let guard = 0;
  while (!state.winner && guard < 8000) {
    guard++;
    const color = state.order[state.turnIndex];
    const options = getMoveOptions(state);
    const choice = seatPolicies[color](state, options, decisionRng);
    const afterPlacement = applyPlacementBookkeeping(state, choice);
    if (afterPlacement.winner) {
      state = afterPlacement;
      break;
    }
    state = settleUntilActionable(afterPlacement, diceRng);
  }
  return state.winner;
}

let wins = 0;
let noWinner = 0;
const start = Date.now();

for (let i = 0; i < gameCount; i++) {
  const seed = seedOffset + i;
  const winner = playGame(mulberry32(seed), mulberry32(seed * 7919 + 1_000_003));
  if (winner === 'red') wins++;
  if (!winner) noWinner++;

  if ((i + 1) % 5 === 0) {
    console.error(
      `[seed ${seedOffset}] game ${i + 1}/${gameCount} done, elapsed=${((Date.now() - start) / 1000).toFixed(0)}s`,
    );
  }
}

console.log(`SHARD_RESULT ${JSON.stringify({ seedOffset, n: gameCount, wins, noWinner })}`);
