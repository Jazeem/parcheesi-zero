/**
 * Benchmarks red (MCTS + RANDOM_VALUE_MCTS_CONFIG, reading the LIVE, current
 * src/ai/value-net-weights.json) against the 3 fixed, frozen-value-net-greedy
 * opponents (src/ai/value-net-weights-frozen-opponent.json, never retrained)
 * — this is the per-round tracking metric for the red-learner track: since
 * both red's search apparatus and the opponents' policy stay IDENTICAL round
 * to round, any change in win rate here is attributable to red's retrained
 * value net specifically (see the design discussion in conversation/
 * BENCHMARKS.md for why the MCTS-vs-no-MCTS difference doesn't confound this
 * — it's a constant present in every round equally).
 *
 * Independent-sample win rate (not CRN-paired like benchmark.ts — pairing
 * across different value-net weight snapshots loaded into the same
 * process's hardcoded `valueOf` import isn't straightforward, and this
 * project's own original 8-round value-net loop tracked progress the same
 * independent-sample way).
 *
 * Usage: tsx scripts/benchmark-redlearner.ts <gameCount> <seedOffset>
 */
import { createInitialState } from '../src/engine/game';
import { applyPlacementBookkeeping, getMoveOptions, settleUntilActionable, startGame } from '../src/engine/turn';
import type { Rng } from '../src/engine/turn';
import type { Color } from '../src/engine/types';
import { COLORS } from '../src/engine/types';
import { mulberry32 } from '../src/engine/rng';
import type { BotPolicy } from '../src/ai/bots';
import { mctsChoose, RANDOM_VALUE_MCTS_CONFIG } from '../src/ai/mcts';
import { loadValueFn } from './load-value-fn';
import { makeValueGreedyPolicy } from '../src/ai/value-greedy';

const frozenValueOf = loadValueFn('src/ai/value-net-weights-frozen-opponent.json');
const frozenPolicy = makeValueGreedyPolicy(frozenValueOf);
const redPolicy: BotPolicy = (s, o, r) => mctsChoose(s, o, r, RANDOM_VALUE_MCTS_CONFIG);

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

const gameCount = Number(process.argv[2] ?? 25);
const seedOffset = Number(process.argv[3] ?? 0);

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
