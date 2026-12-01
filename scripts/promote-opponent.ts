/**
 * Promotes red's current live net (src/ai/value-net-weights.json) to become
 * the new frozen opponent snapshot (src/ai/value-net-weights-frozen-
 * opponent.json), creating the "arms race" pressure the plain frozen-
 * opponent design was missing: once red has demonstrated a statistically
 * significant, CONFIRMED improvement over the current opponent, that
 * improvement becomes the new baseline to beat, so there's always a moving
 * target instead of a fixed one red can plateau against indefinitely.
 *
 * Deliberately a separate, manual step rather than something a round script
 * does automatically: promoting on the first round that crosses z >= 1.96 is
 * exactly the "optional stopping" mistake this project has been burned by
 * before (round 3's apparent jump to 66.25% didn't replicate in round 4) —
 * checking significance after every round and promoting at the first crossing
 * inflates the true false-positive rate well above 5%. Promote only after a
 * CONFIRMATION benchmark (fresh seeds, same net) also comes back significant,
 * not on a single round's result alone.
 *
 * Usage: tsx scripts/promote-opponent.ts
 */
import { copyFileSync } from 'fs';

copyFileSync('src/ai/value-net-weights.json', 'src/ai/value-net-weights-frozen-opponent.json');
console.log('Promoted src/ai/value-net-weights.json -> src/ai/value-net-weights-frozen-opponent.json');
console.log('Next step: run a fresh calibration benchmark (live == frozen now) to re-establish the baseline win rate before the next round.');
