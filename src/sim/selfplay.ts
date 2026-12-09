import type { Color } from '../engine/types';
import { COLORS } from '../engine/types';
import { createInitialState } from '../engine/game';
import type { Rng } from '../engine/turn';
import { startGame, applyTurnPlacement, getMoveOptions } from '../engine/turn';
import { currentColor } from '../engine/game';
import { mulberry32 } from '../engine/rng';
import type { BotPolicy } from '../ai/bots';
import { randomPolicy, heuristicPolicy } from '../ai/bots';
import type { MctsConfig } from '../ai/mcts';
import { mctsChoose } from '../ai/mcts';
import { valueOf } from '../ai/value-net';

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

function runMatch(label: string, seatPolicies: Record<Color, BotPolicy>, games: number, seedBase: number) {
  const wins: Record<string, number> = {};
  let noWinner = 0;
  for (let g = 0; g < games; g++) {
    const rng = mulberry32(seedBase + g * 7919);
    const winner = playGame(seatPolicies, rng);
    if (winner) wins[winner] = (wins[winner] ?? 0) + 1;
    else noWinner++;
  }
  console.log(`\n=== ${label} (${games} games) ===`);
  for (const c of COLORS) {
    const w = wins[c] ?? 0;
    console.log(`  ${c.padEnd(7)} ${w.toString().padStart(4)} wins  (${((w / games) * 100).toFixed(1)}%)`);
  }
  if (noWinner) console.log(`  (no winner within turn cap: ${noWinner})`);
}

const fastMcts: MctsConfig = {
  timeBudgetMs: 10_000,
  maxIterations: 60,
  rolloutTurnCap: 700,
  explorationConstant: 1.1,
  leafEval: 'rollout',
  hybridLambda: 0.5,
  leafRolloutPolicy: 'heuristic',
  rolloutCapEval: 'heuristic',
  valueFn: valueOf,
  rolloutEpsilon: 0,
};
const strongMcts: MctsConfig = {
  timeBudgetMs: 10_000,
  maxIterations: 300,
  rolloutTurnCap: 700,
  explorationConstant: 1.1,
  leafEval: 'rollout',
  hybridLambda: 0.5,
  leafRolloutPolicy: 'heuristic',
  rolloutCapEval: 'heuristic',
  valueFn: valueOf,
  rolloutEpsilon: 0,
};

const mctsPolicyFast: BotPolicy = (s, o, r) => mctsChoose(s, o, r, fastMcts);
const mctsPolicyStrong: BotPolicy = (s, o, r) => mctsChoose(s, o, r, strongMcts);

console.log('Parcheesi AI self-play strength check');

runMatch(
  'baseline: 4x random',
  { red: randomPolicy, blue: randomPolicy, yellow: randomPolicy, green: randomPolicy },
  200,
  1,
);

runMatch(
  'baseline: 4x heuristic',
  { red: heuristicPolicy, blue: heuristicPolicy, yellow: heuristicPolicy, green: heuristicPolicy },
  200,
  2,
);

runMatch(
  'heuristic (red) vs 3x random',
  { red: heuristicPolicy, blue: randomPolicy, yellow: randomPolicy, green: randomPolicy },
  200,
  3,
);

runMatch(
  'MCTS-fast (red) vs 3x random',
  { red: mctsPolicyFast, blue: randomPolicy, yellow: randomPolicy, green: randomPolicy },
  20,
  4,
);

runMatch(
  'MCTS-fast (red) vs 3x heuristic',
  { red: mctsPolicyFast, blue: heuristicPolicy, yellow: heuristicPolicy, green: heuristicPolicy },
  20,
  5,
);

runMatch(
  'MCTS-strong (red) vs 3x heuristic',
  { red: mctsPolicyStrong, blue: heuristicPolicy, yellow: heuristicPolicy, green: heuristicPolicy },
  16,
  6,
);
