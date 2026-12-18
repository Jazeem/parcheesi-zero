import type { GameState, Placement } from '../engine/types';
import type { AiRequest, AiResponse } from './worker';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (p: Placement) => void>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<AiResponse>) => {
      const resolve = pending.get(ev.data.id);
      if (resolve) {
        pending.delete(ev.data.id);
        resolve(ev.data.placement);
      }
    };
  }
  return worker;
}

export function requestAiMove(state: GameState): Promise<Placement> {
  return new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    const req: AiRequest = { id, state };
    getWorker().postMessage(req);
  });
}
