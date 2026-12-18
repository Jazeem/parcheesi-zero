// Summarises browser game logs written by the dev server (game-logs/*.json, see
// src/ui/game-logger.ts and vite.config.ts).
//
// usage: npx tsx scripts/analyse-game-logs.ts [file-or-dir ...]   (default: game-logs/)
//
// For each game: seats, winner, length, every capture (who took whom, and the
// mover's previous decision that left the victim exposed), and every human
// decision the live bot would have played differently.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { GameState, Placement } from '../src/engine/types';
import { getMoveOptions } from '../src/engine/turn';
import { expectimaxChoose, LIVE_EXPECTIMAX_CONFIG } from '../src/ai/expectimax';
import type { GameRecord } from '../src/ui/game-logger';

function files(args: string[]): string[] {
  const roots = args.length ? args : ['game-logs'];
  return roots
    .flatMap((r) => (statSync(r).isDirectory() ? readdirSync(r).map((f) => join(r, f)) : [r]))
    .filter((f) => f.endsWith('.json'))
    .sort();
}

const fmt = (p: Placement) =>
  `${p.pawn.color}#${p.pawn.index + 1} ${p.leavesYard ? 'out' : `${p.from}→${p.to}`} (die ${p.dieUsed}${p.isSumMove ? ' sum' : ''})`;
const same = (a: Placement, b: Placement) =>
  a.pawn.color === b.pawn.color && a.pawn.index === b.pawn.index && a.to === b.to && a.dieUsed === b.dieUsed;

for (const f of files(process.argv.slice(2))) {
  const g = JSON.parse(readFileSync(f, 'utf8')) as GameRecord;
  const humans = Object.entries(g.seats).filter(([, c]) => c === 'human').map(([c]) => c);
  console.log(`\n=== ${f}\n  bot: ${g.bot}\n  humans: ${humans.join(',') || 'none'}  winner: ${g.winner ?? '(unfinished)'}  decisions: ${g.decisions.length}`);

  let disagreements = 0;
  for (const d of g.decisions) {
    const p = d.placement;
    for (const v of p.captures) {
      const prev = g.decisions.filter((x) => x.ply < d.ply && x.color === v.color).at(-1);
      console.log(`  ply ${d.ply}: ${d.controller} ${fmt(p)} CAPTURES ${v.color}#${v.index + 1}` +
        (prev ? `  (victim's last decision, ply ${prev.ply}: ${fmt(prev.placement)})` : ''));
    }
    if (d.controller === 'human') {
      const state = { ...d.state, log: [], logSeq: 0 } as unknown as GameState;
      const options = getMoveOptions(state);
      if (options.length > 1) {
        const bot = expectimaxChoose(state, options, LIVE_EXPECTIMAX_CONFIG);
        if (!same(bot, p)) {
          disagreements++;
          console.log(`  ply ${d.ply}: human played ${fmt(p)}; bot would play ${fmt(bot)}  [dice ${state.diceQueue.join(',')}${state.bonusMoves.length ? ` bonus ${state.bonusMoves.join(',')}` : ''}]`);
        }
      }
    }
  }
  const humanDecisions = g.decisions.filter((d) => d.controller === 'human').length;
  if (humanDecisions) console.log(`  human decisions: ${humanDecisions}, bot disagreed with ${disagreements}`);
}
