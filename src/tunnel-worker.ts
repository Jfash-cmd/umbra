/**
 * A tunnel worker: one child process = one Nym client identity = one exit.
 *
 * Nym's tunnel is a per-process singleton that cannot be restarted once torn
 * down, so Umbra isolates identities (and rotates exits) by running each tunnel
 * in its own process. The parent (the Umbra runtime) has no network access at
 * all; it only talks to these workers over the IPC channel.
 *
 * UMBRA_WORKER_MODE=clearnet starts a "naked" worker that uses the normal
 * internet. It exists only for the side-by-side comparison and latency
 * baseline in the routing report; Umbra never falls back to it.
 */
import type { WorkerRequest, WorkerMessage } from './protocol.ts';

const mode = process.env.UMBRA_WORKER_MODE === 'clearnet' ? 'clearnet' : 'mixnet';
const send = (m: WorkerMessage) => process.send?.(m);

// Report the tunnel's own setup traffic (Nym API lookups and the entry-gateway
// WebSocket) so the routing report can list it as the one clearnet exception.
if (mode === 'mixnet') {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input?.url ?? String(input);
    const t = Date.now();
    try {
      const res = await realFetch(input, init);
      send({ type: 'bootstrap', url, kind: 'nym-api', status: res.status, ms: Date.now() - t });
      return res;
    } catch (e) {
      send({ type: 'bootstrap', url, kind: 'nym-api', error: String(e), ms: Date.now() - t });
      throw e;
    }
  }) as typeof fetch;
  const RealWS = (globalThis as any).WebSocket;
  if (RealWS) {
    (globalThis as any).WebSocket = class extends RealWS {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        send({ type: 'bootstrap', url: String(url), kind: 'nym-gateway' });
      }
    };
  }
}

let mixFetch: (input: string, init?: RequestInit) => Promise<Response>;

async function start() {
  const t0 = Date.now();
  if (mode === 'clearnet') {
    mixFetch = (input, init) => fetch(input, init);
    send({ type: 'ready', ms: 0, mode });
    return;
  }
  const mf = await import('@nymproject/mix-fetch');
  const quiet = process.env.UMBRA_DEBUG ? null : silenceConsole();
  try {
    await mf.setupMixTunnel({
      connectTimeoutMs: Number(process.env.UMBRA_CONNECT_TIMEOUT_MS ?? 90_000),
      dnsTimeoutMs: 30_000,
      forceTls: true,
      preferredIpr: process.env.UMBRA_PREFERRED_IPR || undefined,
    });
  } finally {
    quiet?.();
  }
  mixFetch = mf.mixFetch as typeof mixFetch;
  send({ type: 'ready', ms: Date.now() - t0, mode });
  // Watch the tunnel: a failed tunnel never recovers, so tell the parent to rotate.
  setInterval(async () => {
    try {
      const s = await mf.getTunnelState();
      if (s.state === 'failed' || s.state === 'shutdown') send({ type: 'state', state: s.state, detail: JSON.stringify(s) });
    } catch {}
  }, 5_000).unref();
}

/** Nym's wasm logs a lot to stdout; keep the parent's console readable. */
function silenceConsole() {
  const keep = { log: console.log, info: console.info, warn: console.warn, debug: console.debug };
  console.log = console.info = console.warn = console.debug = () => {};
  return () => Object.assign(console, keep);
}

async function handle(req: WorkerRequest) {
  const t = Date.now();
  try {
    const body = req.init.bodyB64 ? Buffer.from(req.init.bodyB64, 'base64') : req.init.body;
    const res = await mixFetch(req.url, {
      method: req.init.method,
      headers: req.init.headers,
      body: body as any,
      redirect: 'follow',
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const headers: [string, string][] = [];
    res.headers.forEach((v, k) => headers.push([k, v]));
    send({ type: 'result', id: req.id, status: res.status, statusText: res.statusText, headers, bodyB64: buf.toString('base64'), ms: Date.now() - t });
  } catch (e: any) {
    send({ type: 'error', id: req.id, message: String(e?.message ?? e), ms: Date.now() - t });
  }
}

// mix-fetch handles one request at a time per tunnel; queue them.
let chain: Promise<void> = Promise.resolve();
process.on('message', (m: WorkerRequest) => {
  if (m?.type !== 'fetch') return;
  chain = chain.then(() => handle(m));
});
process.on('disconnect', () => process.exit(0));

start().catch((e) => {
  send({ type: 'fatal', message: String(e?.stack ?? e) });
  setTimeout(() => process.exit(1), 100);
});
