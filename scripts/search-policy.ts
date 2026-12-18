/**
 * The live bot's search (LIVE_EXPECTIMAX_CONFIG) on a given net, as a
 * BotPolicy for the benchmark and self-play scripts.
 *
 * `mode` is an optional JSON override of the live config, e.g.
 * '{"beam":10}' or '{"rollouts":null}' (no rollout tie-breaker) or
 * '{"rollouts":{"n":84,"steps":4,"eps":0.01}}'. Older modes with an
 * "algo":"expectimax" key are accepted (the key is ignored).
 */
import type { BotPolicy } from '../src/ai/bots';
import { expectimaxChoose, LIVE_EXPECTIMAX_CONFIG, type ExpectimaxConfig } from '../src/ai/expectimax';
import type { ValueFn } from '../src/ai/value-net';
import { loadValueFn } from './load-value-fn';

export function searchConfig(valueFn: ValueFn, mode?: string): ExpectimaxConfig {
  const o = mode ? (JSON.parse(mode) as Partial<ExpectimaxConfig> & { rollouts?: ExpectimaxConfig['rollouts'] | null }) : {};
  return {
    valueFn,
    beam: o.beam ?? LIVE_EXPECTIMAX_CONFIG.beam,
    maxLeaves: o.maxLeaves ?? LIVE_EXPECTIMAX_CONFIG.maxLeaves,
    rollouts: o.rollouts === null ? undefined : (o.rollouts ?? LIVE_EXPECTIMAX_CONFIG.rollouts),
  };
}

export function searchPolicy(weightsPath: string, mode?: string): BotPolicy {
  const cfg = searchConfig(loadValueFn(weightsPath), mode);
  return (s, o) => expectimaxChoose(s, o, cfg);
}
