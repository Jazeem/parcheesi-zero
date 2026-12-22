/**
 * Writes a randomly initialised value net: champion 0 of a from-scratch
 * arms-race run.
 *
 * Usage: tsx scripts/init-value-net.ts <outFile> [hiddenSize=64] [seed=1]
 */
import { writeFileSync } from 'fs';
import { FEATURE_COUNT } from '../src/ai/features';
import { createMlp, serializeMlp } from '../src/ai/mlp';
import { mulberry32 } from '../src/engine/rng';

const [out, hiddenArg, seedArg] = process.argv.slice(2);
if (!out) throw new Error('usage: <outFile> [hiddenSize] [seed]');
writeFileSync(out, serializeMlp(createMlp(FEATURE_COUNT, Number(hiddenArg ?? 64), mulberry32(Number(seedArg ?? 1)))));
console.log(`Wrote a random ${FEATURE_COUNT}-${hiddenArg ?? 64}-1 net to ${out}`);
