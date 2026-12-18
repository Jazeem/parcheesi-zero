/**
 * Same-table head-to-head between two value nets, both wrapped in the live
 * bot's search (RANDOM_VALUE_MCTS_CONFIG). Net A sits at red + yellow, net B
 * at blue + green; every seed is then replayed with the seats swapped, so
 * neither net gets a seat-order or dice advantage. With no edge, each net's
 * two seats together win 50% of games.
 *
 * Nets with a smaller inputSize than today's encoding (e.g. the 313-feature
 * nets from before the a55c8ff feature audit) work as-is: the 13 newer
 * features were appended at the end of encodeState, and mlp.forward only
 * reads the first `inputSize` inputs.
 *
 * Usage: tsx scripts/benchmark-h2h-mcts.ts <seedCount> <seedOffset> <weightsA> <weightsB> [modeA] [modeB]
 *   Plays 2 * seedCount games. Prints a SHARD_RESULT line with winsA/winsB/n.
 *   modeA / modeB (optional; default = the live search): 'oneply' =
 *   one-ply value-greedy, no search; or a JSON MctsConfig override merged
 *   onto RANDOM_VALUE_MCTS_CONFIG, e.g. '{"leafEval":"network"}'.
 */
import { createInitialState } from '../src/engine/game';
import { applyPlacementBookkeeping, getMoveOptions, settleUntilActionable, startGame } from '../src/engine/turn';
import type { Rng } from '../src/engine/turn';
import type { Color } from '../src/engine/types';
import { COLORS } from '../src/engine/types';
import { mulberry32 } from '../src/engine/rng';
import type { BotPolicy } from '../src/ai/bots';
import { mctsChoose, RANDOM_VALUE_MCTS_CONFIG } from '../src/ai/mcts';
import { makeValueGreedyPolicy } from '../src/ai/value-greedy';
import { expectimaxChoose } from '../src/ai/expectimax';
import { loadValueFn } from './load-value-fn';

function mctsPolicyFor(weightsPath: string, mode?: string): BotPolicy {
  const valueFn = loadValueFn(weightsPath);
  if (mode === 'oneply') return makeValueGreedyPolicy(valueFn, 0);
  const override = mode ? JSON.parse(mode) : {};
  if (override.algo === 'expectimax') {
    const cfg = { valueFn, beam: override.beam ?? 6, maxLeaves: override.maxLeaves ?? 2000, blend: override.blend ?? 1, depth: override.depth ?? 1, replyTemp: override.replyTemp ?? 0, threatLambda: override.threatLambda ?? 0, rollouts: override.rollouts };
    return (s, o) => expectimaxChoose(s, o, cfg);
  }
  const config = { ...RANDOM_VALUE_MCTS_CONFIG, ...override, valueFn };
  return (s, o, r) => mctsChoose(s, o, r, config);
}

function playGame(seatPolicies: Record<Color, BotPolicy>, diceRng: Rng, decisionRng: Rng): Color | null {
  const seats = COLORS.map((c) => ({ color: c, controller: 'ai' as const }));
  let state = startGame(createInitialState(seats), diceRng);
  let guard = 0;
  while (!state.winner && guard < 8000) {
    guard++;
    const color = state.order[state.turnIndex];
    const choice = seatPolicies[color](state, getMoveOptions(state), decisionRng);
    const afterPlacement = applyPlacementBookkeeping(state, choice);
    if (afterPlacement.winner) {
      state = afterPlacement;
      break;
    }
    state = settleUntilActionable(afterPlacement, diceRng);
  }
  return state.winner;
}

const seedCount = Number(process.argv[2] ?? 10);
const seedOffset = Number(process.argv[3] ?? 0);
const weightsA = process.argv[4];
const weightsB = process.argv[5];
if (!weightsA || !weightsB) throw new Error('usage: <seedCount> <seedOffset> <weightsA> <weightsB>');

const a = mctsPolicyFor(weightsA, process.argv[6]);
const b = mctsPolicyFor(weightsB, process.argv[7]);
const layouts: Array<{ policies: Record<Color, BotPolicy>; aSeats: Color[] }> = [
  { policies: { red: a, blue: b, yellow: a, green: b }, aSeats: ['red', 'yellow'] },
  { policies: { red: b, blue: a, yellow: b, green: a }, aSeats: ['blue', 'green'] },
];

let winsA = 0;
let winsB = 0;
let noWinner = 0;
let n = 0;
const start = Date.now();
for (let i = 0; i < seedCount; i++) {
  const seed = seedOffset + i;
  for (const layout of layouts) {
    const winner = playGame(layout.policies, mulberry32(seed), mulberry32(seed * 7919 + 1_000_003));
    n++;
    if (!winner) noWinner++;
    else if (layout.aSeats.includes(winner)) winsA++;
    else winsB++;
  }
  console.error(`[seed ${seedOffset}] ${n}/${2 * seedCount} games, A=${winsA} B=${winsB}, elapsed=${((Date.now() - start) / 1000).toFixed(0)}s`);
}

console.log(`SHARD_RESULT ${JSON.stringify({ seedOffset, n, winsA, winsB, noWinner })}`);
