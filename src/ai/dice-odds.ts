/** All 36 equally-likely (d1, d2) outcomes, precomputed once. */
export const ALL_ROLLS: [number, number][] = (() => {
  const rolls: [number, number][] = [];
  for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) rolls.push([a, b]);
  return rolls;
})();

/** Every distance a single pawn could end up having traveled this impulse:
 *  d1 alone, d2 alone, or d1+d2 by playing both dice on that same pawn one
 *  after the other (still fully legal — see engine/turn.ts — even though the
 *  dice are never combined into one direct hop for a single move). */
export function diceOptionsFor(d1: number, d2: number): number[] {
  return d1 === d2 ? [d1, d1 + d2] : [d1, d2, d1 + d2];
}

/**
 * Probability (0..1) that, on the opponent's very next roll, at least one of
 * their `attackerDistances` (gaps from an attacker pawn to our pawn) is
 * reachable — via one die, or by walking the same pawn there with both.
 * Doesn't account for a double chaining into a further roll (and so on) —
 * that's a deliberate simplification for this fast heuristic; the MCTS
 * search above it captures that deeper risk by actually simulating ahead.
 */
export function captureProbability(distances: number[]): number {
  const reachable = new Set(distances.filter((d) => d >= 1 && d <= 12));
  if (reachable.size === 0) return 0;
  let hits = 0;
  for (const [a, b] of ALL_ROLLS) {
    const opts = diceOptionsFor(a, b);
    if (opts.some((o) => reachable.has(o))) hits++;
  }
  return hits / 36;
}
