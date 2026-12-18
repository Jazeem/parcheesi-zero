/**
 * Adds search-value labels to self-play checkpoints: for each row, `v` = each
 * color's value (COLORS order) from a one-roll expectimax look-ahead with the
 * given net (expectimax.ts lookaheadValues). train-value-net.ts blends these
 * with the game outcome when LABEL_MIX > 0.
 *
 * Usage: tsx scripts/label-search-values.ts <inFile> <outFile> <weightsPath> [stride]
 *   stride k keeps every k-th row (default 1).
 */
import { readFileSync, writeFileSync, appendFileSync } from 'fs';
import type { GameState } from '../src/engine/types';
import { lookaheadValues } from '../src/ai/expectimax';
import { loadValueFn } from './load-value-fn';

const [inFile, outFile, weights, strideArg] = process.argv.slice(2);
const stride = Number(strideArg ?? 1);
const valueFn = loadValueFn(weights);
const lines = readFileSync(inFile, 'utf8').split('\n').filter((l) => l.trim());
writeFileSync(outFile, '');
let buf: string[] = [];
const start = Date.now();
for (let i = 0; i < lines.length; i += stride) {
  const row = JSON.parse(lines[i]);
  const state: GameState = {
    players: row.players, order: row.order, turnIndex: row.turnIndex, diceQueue: [], lastRoll: [],
    doubleStreak: row.doubleStreak, bonusMoves: [], lastBlockadeBreakTo: null, winner: null, log: [], logSeq: 0,
  };
  row.v = lookaheadValues(state, valueFn).map((x) => Math.round(x * 1e4) / 1e4);
  buf.push(JSON.stringify(row));
  if (buf.length >= 2000) { appendFileSync(outFile, buf.join('\n') + '\n'); buf = []; console.log(`${i}/${lines.length} ${((Date.now() - start) / 1000).toFixed(0)}s`); }
}
if (buf.length) appendFileSync(outFile, buf.join('\n') + '\n');
console.log(`LABEL_DONE ${inFile}`);
