/**
 * Aggregates SHARD_RESULT lines printed by benchmark.ts across parallel
 * shards, and reports both configs' raw win rates (with independent-sample
 * SE, for comparability with older BENCHMARKS.md entries) and the paired
 * win differential (with its own SE) — the number that actually answers
 * "did A beat B," since it's the one the shared-dice-stream design in
 * benchmark.ts reduces the variance of.
 *
 * Usage: tsx scripts/aggregate-benchmark.ts <logFile> [logFile...]
 */
import { readFileSync } from 'fs';

interface ShardResult {
  configA: string;
  configB: string;
  opponent: string;
  n: number;
  winsA: number;
  winsB: number;
  diffSum: number;
  diffSqSum: number;
}

const files = process.argv.slice(2);
if (files.length === 0) throw new Error('Usage: tsx scripts/aggregate-benchmark.ts <logFile> [logFile...]');

const shards: ShardResult[] = [];
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  for (const line of text.split('\n')) {
    const marker = 'SHARD_RESULT ';
    const idx = line.indexOf(marker);
    if (idx === -1) continue;
    shards.push(JSON.parse(line.slice(idx + marker.length)));
  }
}
if (shards.length === 0) throw new Error('No SHARD_RESULT lines found in the given file(s).');

const configA = shards[0].configA;
const configB = shards[0].configB;
const opponent = shards[0].opponent;

let n = 0;
let winsA = 0;
let winsB = 0;
let diffSum = 0;
let diffSqSum = 0;
for (const s of shards) {
  n += s.n;
  winsA += s.winsA;
  winsB += s.winsB;
  diffSum += s.diffSum;
  diffSqSum += s.diffSqSum;
}

const rateA = winsA / n;
const rateB = winsB / n;
const seA = Math.sqrt((rateA * (1 - rateA)) / n);
const seB = Math.sqrt((rateB * (1 - rateB)) / n);

const meanDiff = diffSum / n;
const varDiff = diffSqSum / n - meanDiff * meanDiff;
const seDiff = Math.sqrt(Math.max(varDiff, 0) / n);
const z = seDiff > 0 ? meanDiff / seDiff : 0;

function pct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

console.log(`=== ${configA} vs ${configB}, both as the 'red' seat vs 3x ${opponent} bots, n=${n} paired games ===`);
console.log(`${configA}: ${winsA}/${n} = ${pct(rateA)} (independent-sample SE ${pct(seA)})`);
console.log(`${configB}: ${winsB}/${n} = ${pct(rateB)} (independent-sample SE ${pct(seB)})`);
console.log(
  `paired win differential (${configA} - ${configB}): ${pct(meanDiff)} ` +
    `(SE ${pct(seDiff)}, z=${z.toFixed(2)}${Math.abs(z) >= 1.96 ? ', |z|>=1.96: significant at p<0.05' : ', not significant at p<0.05'})`,
);
