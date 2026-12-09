/**
 * Diagnostic: is validation BCE loss dominated by easy, already-decided
 * positions, leaving the net under-accurate specifically on the close,
 * contested positions that actually matter for MCTS root decisions?
 *
 * Reuses train-value-net.ts's exact game-grouping/90-10 split (same seed,
 * same grouping-by-contiguous-winner heuristic) so "val examples" here means
 * the same held-out set that script reports a loss number for. Bins every
 * val example by |prediction - 0.5| (prediction confidence) and reports
 * count share, mean BCE, and 0.5-threshold accuracy per bin.
 *
 * Usage: tsx scripts/analyze-contested-accuracy.ts [dataDir] [weightsPath]
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Color, GameState } from '../src/engine/types';
import { encodeState } from '../src/ai/features';
import { deserializeMlp, forward, type Example } from '../src/ai/mlp';
import { mulberry32 } from '../src/engine/rng';

interface CheckpointRow {
  players: GameState['players'];
  order: GameState['order'];
  turnIndex: number;
  doubleStreak: number;
  winner: Color | null;
}

const dataDir = process.argv[2] ?? 'scripts/data/round2_red';
const weightsPath = process.argv[3] ?? 'src/ai/value-net-weights.json';

function toGameState(row: CheckpointRow): GameState {
  return {
    players: row.players,
    order: row.order,
    turnIndex: row.turnIndex,
    diceQueue: [],
    lastRoll: [],
    doubleStreak: row.doubleStreak,
    bonusMoves: [],
    lastBlockadeBreakTo: null,
    winner: null,
    log: [],
    logSeq: 0,
  };
}

interface GameGroup {
  rows: CheckpointRow[];
}

const shardFiles = readdirSync(dataDir).filter((f) => f.endsWith('.ndjson'));
if (shardFiles.length === 0) {
  console.error(`No .ndjson shards found in ${dataDir}.`);
  process.exit(1);
}

const games: GameGroup[] = [];
for (const file of shardFiles) {
  const text = readFileSync(join(dataDir, file), 'utf8');
  const rows: CheckpointRow[] = text
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l));
  let current: GameGroup | null = null;
  for (const row of rows) {
    if (!current || current.rows[current.rows.length - 1].winner !== row.winner) {
      current = { rows: [] };
      games.push(current);
    }
    current.rows.push(row);
  }
}

const splitRng = mulberry32(777);
const valGames: GameGroup[] = [];
for (const g of games) {
  const isVal = !(splitRng() < 0.9);
  if (isVal) valGames.push(g);
}

// train-red-value-net.ts (what actually trained this net) only ever encodes
// from RED's perspective, label = (winner === 'red') — unlike
// train-value-net.ts's 4-perspectives-per-row expansion. Must match exactly,
// or most "val examples" here would be inputs/labels the net was never
// trained to handle at all, which would swamp this analysis with a bogus
// out-of-distribution effect instead of the real easy-vs-contested one.
const valExamples: Example[] = [];
for (const g of valGames) {
  for (const row of g.rows) {
    const state = toGameState(row);
    valExamples.push({
      features: encodeState(state, 'red'),
      label: row.winner === 'red' ? 1 : 0,
    });
  }
}

const positiveRate = valExamples.filter((e) => e.label === 1).length / valExamples.length;
const priorLoss = -(positiveRate * Math.log(positiveRate) + (1 - positiveRate) * Math.log(1 - positiveRate));
console.log(`Loaded ${games.length} games (${valGames.length} val games), ${valExamples.length} val examples.`);
console.log(`Val positive rate: ${positiveRate.toFixed(3)}, constant-prior baseline loss: ${priorLoss.toFixed(4)}`);

const mlp = deserializeMlp(readFileSync(weightsPath, 'utf8'));
console.log(`Weights: ${weightsPath} (hiddenSize=${mlp.hiddenSize}${mlp.hiddenSize2 ? `, hiddenSize2=${mlp.hiddenSize2}` : ''})`);

// Bins by |prediction - 0.5|: bin 0 = most contested [0, 0.1) ... bin 4 = most confident [0.4, 0.5].
const BIN_COUNT = 5;
const binCounts = new Array(BIN_COUNT).fill(0);
const binLossSum = new Array(BIN_COUNT).fill(0);
const binCorrect = new Array(BIN_COUNT).fill(0);

let totalLoss = 0;
let totalCorrect = 0;
const eps = 1e-12;

for (const { features, label } of valExamples) {
  const pred = forward(mlp, features);
  const loss = -(label * Math.log(pred + eps) + (1 - label) * Math.log(1 - pred + eps));
  const correct = (pred >= 0.5 ? 1 : 0) === label ? 1 : 0;
  totalLoss += loss;
  totalCorrect += correct;

  const confidence = Math.abs(pred - 0.5); // 0 = coin flip, 0.5 = maximally confident
  const bin = Math.min(BIN_COUNT - 1, Math.floor(confidence * BIN_COUNT * 2) );
  binCounts[bin]++;
  binLossSum[bin] += loss;
  binCorrect[bin] += correct;
}

console.log(`\nOverall: meanLoss=${(totalLoss / valExamples.length).toFixed(4)} accuracy=${((totalCorrect / valExamples.length) * 100).toFixed(1)}%`);

console.log(`\nBins by |prediction - 0.5| (0 = coin-flip/contested, 0.5 = fully confident):`);
console.log(`bin        range        count   share   meanLoss   accuracy`);
for (let b = 0; b < BIN_COUNT; b++) {
  const lo = (b / BIN_COUNT / 2).toFixed(2);
  const hi = ((b + 1) / BIN_COUNT / 2).toFixed(2);
  const count = binCounts[b];
  const share = ((count / valExamples.length) * 100).toFixed(1);
  const meanLoss = count > 0 ? (binLossSum[b] / count).toFixed(4) : 'n/a';
  const acc = count > 0 ? ((binCorrect[b] / count) * 100).toFixed(1) : 'n/a';
  console.log(`[${b}]  [${lo},${hi})  ${count.toString().padStart(7)}  ${share.padStart(5)}%  ${meanLoss.padStart(8)}  ${acc.padStart(7)}%`);
}

// Loss-mass share: what fraction of TOTAL loss comes from each bin (vs its
// count share) — if the "easy positions dominate the aggregate" theory is
// right, the confident bins should carry a count share far above their
// loss share (i.e. they're cheap to get right and don't need improving),
// while the contested bin should carry a loss share far above its count
// share (i.e. it's where the real remaining error lives) BUT its absolute
// loss contribution to the total may still be small if it's a tiny fraction
// of examples — the key number is bin[0]'s accuracy itself: if it's barely
// above 50%, the net has essentially no discriminative signal exactly where
// MCTS needs it most.
console.log(`\nLoss-mass share per bin (bin's share of TOTAL summed loss):`);
for (let b = 0; b < BIN_COUNT; b++) {
  const lossShare = ((binLossSum[b] / totalLoss) * 100).toFixed(1);
  console.log(`[${b}]  lossShare=${lossShare}%`);
}
