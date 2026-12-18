import type { GameState, Placement } from '../engine/types';
import { getMoveOptions } from '../engine/turn';
import { expectimaxChoose, LIVE_EXPECTIMAX_CONFIG } from './expectimax';

export interface AiRequest {
  id: number;
  state: GameState;
}

export interface AiResponse {
  id: number;
  placement: Placement;
}

self.onmessage = (ev: MessageEvent<AiRequest>) => {
  const { id, state } = ev.data;
  const placement = expectimaxChoose(state, getMoveOptions(state), LIVE_EXPECTIMAX_CONFIG);
  const response: AiResponse = { id, placement };
  (self as unknown as Worker).postMessage(response);
};
