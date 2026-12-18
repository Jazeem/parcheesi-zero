import type { GameState, Placement } from '../engine/types';
import { getMoveOptions } from '../engine/turn';
import type { MctsConfig } from './mcts';
import { mctsChoose, NETWORK_LEAF_MCTS_CONFIG } from './mcts';
import { expectimaxChoose, LIVE_EXPECTIMAX_CONFIG } from './expectimax';

export interface AiRequest {
  id: number;
  state: GameState;
  /** Passing an MCTS config switches this request back to the old
   *  network-leaf MCTS; by default the live bot is 2-ply expectimax. */
  config?: Partial<MctsConfig>;
}

export interface AiResponse {
  id: number;
  placement: Placement;
}

self.onmessage = (ev: MessageEvent<AiRequest>) => {
  const { id, state, config } = ev.data;
  const options = getMoveOptions(state);
  let placement: Placement;
  if (config) {
    const merged: MctsConfig = { ...NETWORK_LEAF_MCTS_CONFIG, ...config };
    placement = mctsChoose(state, options, () => Math.random(), merged);
  } else {
    placement = expectimaxChoose(state, options, LIVE_EXPECTIMAX_CONFIG);
  }
  const response: AiResponse = { id, placement };
  (self as unknown as Worker).postMessage(response);
};
