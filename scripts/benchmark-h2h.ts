/**
 * Same-table head-to-head between two bots (net + search settings). Bot A
 * sits at red + yellow, bot B at blue + green; every seed is then replayed
 * with the seats swapped, so neither gets a seat-order or dice advantage.
 * With no edge, each bot's two seats together win 50% of games.
 *
 * Usage: tsx scripts/benchmark-h2h.ts <seedCount> <seedOffset> <weightsA> <weightsB> [modeA] [modeB]
 *   Plays 2 * seedCount games. Prints a SHARD_RESULT line with winsA/winsB/n.
 *   modeA / modeB: optional JSON overrides of the live search, see
 *   scripts/search-policy.ts (default = the live bot exactly).
 */
import { createInitialState } from '../src/engine/game';
import { applyPlacementBookkeeping, getMoveOptions, settleUntilActionable, startGame } from '../src/engine/turn';
import type { Rng } from '../src/engine/turn';
import type { Color } from '../src/engine/types';
import { COLORS } from '../src/engine/types';
import { mulberry32 } from '../src/engine/rng';
import type { BotPolicy } from '../src/ai/bots';
import { searchPolicy } from './search-policy';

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

const a = searchPolicy(weightsA, process.argv[6]);
const b = searchPolicy(weightsB, process.argv[7]);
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
