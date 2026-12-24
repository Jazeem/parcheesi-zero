/** Same traces from the TypeScript engine and bot; see parity.cpp. */
import { createInitialState } from '../../src/engine/game';
import { applyPlacementBookkeeping, getMoveOptions, performRoll, settleUntilActionable, settleUntilActionableOrRoll, startGame } from '../../src/engine/turn';
import { COLORS } from '../../src/engine/types';
import { mulberry32 } from '../../src/engine/rng';
import { searchPolicy } from '../search-policy';
import { loadValueFn } from '../load-value-fn';
const [kind, s0, n, net, ro] = process.argv.slice(2);
const value = loadValueFn(net);
const bot = kind === 'bot' ? searchPolicy(net, ro === '1' ? '{}' : '{"rollouts":null}') : null;
for (let g = 0; g < Number(n); g++) {
  const seed = Number(s0) + g, dice = mulberry32(seed), dec = mulberry32(seed * 7919 + 1000003);
  let s = startGame(createInitialState(COLORS.map((c) => ({ color: c, controller: 'ai' as const }))), dice);
  let h = 1469598103934665603n, k = 0, sum = 0;
  while (!s.winner && k < 8000) {
    k++;
    const o = getMoveOptions(s);
    const m = bot ? bot(s, o, dec) : o[Math.floor(dec() * o.length)];
    for (const x of [o.length, m.pawn.index, m.to, m.dieUsed, m.isSumMove ? 1 : 0, s.turnIndex]) h = BigInt.asUintN(64, (h ^ BigInt(x + 1000)) * 1099511628211n);
    s = applyPlacementBookkeeping(s, m);
    if (s.winner) break;
    const t = settleUntilActionableOrRoll(s);
    if (t.needsRoll) {
      COLORS.forEach((c, q) => (sum += (q + 1) * value(t.state, c)));
      s = settleUntilActionable(performRoll(t.state, dice, t.streakBase), dice);
    } else s = t.state;
  }
  console.log(`${seed} w=${s.winner ? COLORS.indexOf(s.winner) : -1} k=${k} h=${h.toString(16).padStart(16, '0')} v=${sum.toFixed(3)}`);
}
