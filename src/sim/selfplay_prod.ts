import type { Color } from '../engine/types';
import { COLORS } from '../engine/types';
import { createInitialState } from '../engine/game';
import type { Rng } from '../engine/turn';
import { startGame, applyTurnPlacement, getMoveOptions } from '../engine/turn';
import { currentColor } from '../engine/game';
import type { BotPolicy } from '../ai/bots';
import { heuristicPolicy } from '../ai/bots';
import { mctsChoose, DEFAULT_MCTS_CONFIG } from '../ai/mcts';

function mulberry32(seed: number): Rng {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function playGame(seatPolicies: Record<Color, BotPolicy>, rng: Rng): Color | null {
  const seats = COLORS.map((c) => ({ color: c, controller: 'ai' as const }));
  let state = startGame(createInitialState(seats), rng);
  let guard = 0;
  while (!state.winner && guard < 8000) {
    guard++;
    const color = currentColor(state);
    const options = getMoveOptions(state);
    const choice = seatPolicies[color](state, options, rng);
    state = applyTurnPlacement(state, choice, rng);
  }
  return state.winner;
}

const mctsPolicyProd: BotPolicy = (s, o, r) => mctsChoose(s, o, r, DEFAULT_MCTS_CONFIG);

const N = 12;
const wins: Record<string, number> = {};
const start = Date.now();
for (let g = 0; g < N; g++) {
  const rng = mulberry32(5000 + g * 7919);
  const winner = playGame({ red: mctsPolicyProd, blue: heuristicPolicy, yellow: heuristicPolicy, green: heuristicPolicy }, rng);
  if (winner) wins[winner] = (wins[winner] ?? 0) + 1;
  console.log(`game ${g + 1}/${N} done, winner=${winner}, elapsed=${((Date.now() - start) / 1000).toFixed(0)}s`);
}
console.log('\n=== MCTS-production (red, 900ms/4000iter) vs 3x heuristic ===');
for (const c of COLORS) {
  const w = wins[c] ?? 0;
  console.log(`  ${c.padEnd(7)} ${w} wins (${((w / N) * 100).toFixed(1)}%)`);
}
