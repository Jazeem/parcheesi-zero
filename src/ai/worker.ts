import type { GameState, Placement } from '../engine/types';
import { getMoveOptions } from '../engine/turn';
import type { MctsConfig } from './mcts';
import { mctsChoose, RANDOM_VALUE_MCTS_CONFIG } from './mcts';

export interface AiRequest {
  id: number;
  state: GameState;
  config?: Partial<MctsConfig>;
}

export interface AiResponse {
  id: number;
  placement: Placement;
}

self.onmessage = (ev: MessageEvent<AiRequest>) => {
  const { id, state, config } = ev.data;
  const options = getMoveOptions(state);
  const rng = () => Math.random();
  const merged: MctsConfig = { ...RANDOM_VALUE_MCTS_CONFIG, ...config };
  const placement = mctsChoose(state, options, rng, merged);
  const response: AiResponse = { id, placement };
  (self as unknown as Worker).postMessage(response);
};
