/** All 36 equally-likely (d1, d2) outcomes, precomputed once. */
export const ALL_ROLLS: [number, number][] = (() => {
  const rolls: [number, number][] = [];
  for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) rolls.push([a, b]);
  return rolls;
})();

/** Every distinct "die value usable this impulse" for a given (d1,d2): d1, d2, and d1+d2. */
export function diceOptionsFor(d1: number, d2: number): number[] {
  return d1 === d2 ? [d1, d1 + d2] : [d1, d2, d1 + d2];
}

/**
 * Probability (0..1) that, on the opponent's very next roll, at least one of
 * their `attackerDistances` (gaps from an attacker pawn to our pawn) is
 * reachable via d1, d2, or d1+d2.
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
