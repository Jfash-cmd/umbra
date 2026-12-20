/** IPC messages between the Umbra runtime and its tunnel workers. */

export interface WorkerRequest {
  type: 'fetch';
  id: number;
  url: string;
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    bodyB64?: string;
  };
}

export type WorkerMessage =
  | { type: 'ready'; ms: number; mode: 'mixnet' | 'clearnet' }
  | { type: 'result'; id: number; status: number; statusText: string; headers: [string, string][]; bodyB64: string; ms: number }
  | { type: 'error'; id: number; message: string; ms: number }
  | { type: 'bootstrap'; url: string; kind: 'nym-api' | 'nym-gateway'; status?: number; error?: string; ms?: number }
  | { type: 'state'; state: string; detail?: string }
  | { type: 'fatal'; message: string };
