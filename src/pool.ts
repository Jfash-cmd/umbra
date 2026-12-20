import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ledger, type FlowKind } from './ledger.ts';
import { classify, hostOf } from './classify.ts';
import type { WorkerMessage, WorkerRequest } from './protocol.ts';

const WORKER = fileURLToPath(new URL('./tunnel-worker.ts', import.meta.url));

export type PoolMode = 'mixnet' | 'naked';

/** Thrown when Umbra refuses to send rather than leak. */
export class UmbraBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UmbraBlockedError';
  }
}

interface RawResponse {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: Buffer;
  ms: number;
}

let tunnelSeq = 0;

/** One child process holding one Nym client (or one clearnet worker in naked mode). */
export class Tunnel {
  readonly id: string;
  readonly mode: PoolMode;
  identity?: string;
  exitIp?: string;
  readyMs?: number;
  readonly startedAt = Date.now();
  dead = false;
  private child: ChildProcess;
  private pending = new Map<number, { resolve: (r: RawResponse) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private seq = 0;
  readonly ready: Promise<void>;
  onDead?: (reason: string) => void;

  constructor(mode: PoolMode, readyTimeoutMs: number) {
    this.mode = mode;
    this.id = `${mode === 'naked' ? 'c' : 't'}${++tunnelSeq}`;
    this.child = fork(WORKER, [], {
      env: { ...process.env, UMBRA_WORKER_MODE: mode === 'naked' ? 'clearnet' : 'mixnet' },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      serialization: 'advanced',
    });
    this.child.stderr?.on('data', (d) => process.env.UMBRA_DEBUG && process.stderr.write(`[${this.id}] ${d}`));
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`tunnel ${this.id} not ready after ${readyTimeoutMs}ms`));
        this.kill('setup timeout');
      }, readyTimeoutMs);
      this.child.on('message', (m: WorkerMessage) => {
        if (m.type === 'ready') {
          clearTimeout(timer);
          this.readyMs = m.ms;
          resolve();
        } else if (m.type === 'fatal') {
          clearTimeout(timer);
          reject(new Error(`tunnel ${this.id} failed: ${m.message.split('\n')[0]}`));
          this.kill('fatal');
        }
      });
    });
    this.ready.catch(() => {});
    this.child.on('message', (m: WorkerMessage) => this.onMessage(m));
    this.child.on('exit', (code) => this.kill(`process exited (${code})`));
  }

  get pid() {
    return this.child.pid;
  }

  private onMessage(m: WorkerMessage) {
    if (m.type === 'result' || m.type === 'error') {
      const p = this.pending.get(m.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(m.id);
      if (m.type === 'error') p.reject(new Error(m.message));
      else p.resolve({ status: m.status, statusText: m.statusText, headers: m.headers, body: Buffer.from(m.bodyB64, 'base64'), ms: m.ms });
    } else if (m.type === 'bootstrap') {
      ledger.record({
        kind: 'nym-bootstrap',
        route: 'clearnet',
        host: hostOf(m.url),
        method: m.kind,
        tunnelId: this.id,
        identity: this.identity,
        status: m.status,
        latencyMs: m.ms,
        error: m.error,
        note: m.kind === 'nym-gateway' ? 'entry gateway connection (carries only Sphinx packets)' : 'Nym network directory lookup',
      });
    } else if (m.type === 'state') {
      this.kill(`tunnel state ${m.state}`);
    }
  }

  request(url: string, init: WorkerRequest['init'], timeoutMs: number): Promise<RawResponse> {
    if (this.dead) return Promise.reject(new Error(`tunnel ${this.id} is dead`));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.send({ type: 'fetch', id, url, init } satisfies WorkerRequest);
    });
  }

  kill(reason: string) {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(`tunnel ${this.id} closed: ${reason}`));
    }
    this.pending.clear();
    try {
      this.child.kill();
    } catch {}
    this.onDead?.(reason);
  }
}

export interface PoolOptions {
  mode?: PoolMode;
  /** Attempts per request, each on a fresh exit after the first failure. */
  maxAttempts?: number;
  requestTimeoutMs?: number;
  readyTimeoutMs?: number;
  /** Pre-warmed tunnels kept ready so a rotation does not wait for setup. */
  spares?: number;
  /** Where the exit-IP check asks. */
  ipEchoUrl?: string;
}

export interface FetchMeta {
  kind?: FlowKind;
  note?: string;
}

/**
 * The pool owns every tunnel. Each "identity" (a wallet, the broadcaster, the
 * receipt watcher, public data) gets its own tunnel and therefore its own exit,
 * so a server cannot link activity across identities by exit IP.
 *
 * Fail-closed retry: if a request times out, the tunnel dies, or the server
 * throttles the exit (429 and friends), the tunnel is replaced with a fresh one
 * and the request is retried there. It is never retried on the normal internet.
 */
export class Pool {
  readonly mode: PoolMode;
  readonly opts: Required<PoolOptions>;
  private byIdentity = new Map<string, Tunnel>();
  private spareTunnels: Tunnel[] = [];
  private closed = false;

  constructor(opts: PoolOptions = {}) {
    this.mode = opts.mode ?? 'mixnet';
    this.opts = {
      mode: this.mode,
      maxAttempts: opts.maxAttempts ?? 3,
      requestTimeoutMs: opts.requestTimeoutMs ?? 30_000,
      readyTimeoutMs: opts.readyTimeoutMs ?? 120_000,
      spares: opts.spares ?? (this.mode === 'naked' ? 0 : 1),
      ipEchoUrl: opts.ipEchoUrl ?? 'https://api.ipify.org?format=json',
    };
  }

  private spawn(): Tunnel {
    return new Tunnel(this.mode, this.opts.readyTimeoutMs);
  }

  private topUpSpares() {
    if (this.closed) return;
    this.spareTunnels = this.spareTunnels.filter((t) => !t.dead);
    while (this.spareTunnels.length < this.opts.spares) {
      const t = this.spawn();
      t.ready.catch(() => {});
      this.spareTunnels.push(t);
    }
  }

  /** Start tunnels for these identities now, so the first real request is not slow. */
  warm(identities: string[]) {
    for (const id of identities) this.tunnelFor(id);
    this.topUpSpares();
  }

  tunnelFor(identity: string): Tunnel {
    const existing = this.byIdentity.get(identity);
    if (existing && !existing.dead) return existing;
    const spare = this.spareTunnels.find((t) => !t.dead);
    let t: Tunnel;
    if (spare) {
      this.spareTunnels.splice(this.spareTunnels.indexOf(spare), 1);
      t = spare;
    } else {
      t = this.spawn();
    }
    t.identity = identity;
    this.byIdentity.set(identity, t);
    this.topUpSpares();
    return t;
  }

  private rotate(identity: string, reason: string): Tunnel {
    const old = this.byIdentity.get(identity);
    old?.kill(`rotated: ${reason}`);
    this.byIdentity.delete(identity);
    const fresh = this.tunnelFor(identity);
    ledger.rotation({ identity, fromTunnel: old?.id, toTunnel: fresh.id, reason });
    return fresh;
  }

  /** fetch() over the identity's tunnel, with fail-closed rotation. */
  async fetch(identity: string, url: string, init: RequestInit = {}, meta: FetchMeta = {}): Promise<Response> {
    if (this.closed) throw new UmbraBlockedError('pool is shut down');
    if (!url.startsWith('https://') && this.mode === 'mixnet') {
      // The exit can read plain HTTP. Refuse rather than expose request contents.
      ledger.record({ kind: meta.kind ?? 'other', route: 'blocked', host: hostOf(url), identity, error: 'plain HTTP refused (exit could read it)' });
      throw new UmbraBlockedError(`refusing non-HTTPS URL over the mixnet: ${url}`);
    }
    const body = await bodyToString(init.body);
    const { kind, method } = classify(url, body.text, meta.kind);
    const headers = headersToRecord(init.headers);
    const reqInit: WorkerRequest['init'] = { method: init.method ?? 'GET', headers, body: body.text, bodyB64: body.b64 };
    const route = this.mode === 'naked' ? 'clearnet' : 'mixnet';
    let lastErr = '';
    for (let attempt = 1; attempt <= this.opts.maxAttempts; attempt++) {
      const tunnel = attempt === 1 ? this.tunnelFor(identity) : this.rotate(identity, lastErr);
      const t0 = Date.now();
      try {
        await tunnel.ready;
        const raw = await tunnel.request(url, reqInit, this.opts.requestTimeoutMs);
        const throttled = isThrottled(raw);
        ledger.record({
          kind, route, host: hostOf(url), method, identity, tunnelId: tunnel.id, exitIp: tunnel.exitIp,
          status: raw.status, latencyMs: Date.now() - t0, attempt, note: throttled ? 'throttled by server' : meta.note,
        });
        if (throttled && attempt < this.opts.maxAttempts) {
          lastErr = `server throttled exit (HTTP ${raw.status})`;
          continue;
        }
        const nullBody = raw.status === 204 || raw.status === 304;
        return new Response(nullBody ? null : new Uint8Array(raw.body), { status: raw.status, statusText: raw.statusText, headers: raw.headers });
      } catch (e: any) {
        lastErr = String(e?.message ?? e).slice(0, 200);
        ledger.record({ kind, route, host: hostOf(url), method, identity, tunnelId: tunnel.id, latencyMs: Date.now() - t0, attempt, error: lastErr });
      }
    }
    throw new UmbraBlockedError(`${hostOf(url)}: gave up after ${this.opts.maxAttempts} exits (${lastErr}). Nothing was sent outside the mixnet.`);
  }

  /** A fetch function bound to one identity, for libraries that take `fetchFn`. */
  fetchFor(identity: string, meta: FetchMeta = {}): typeof fetch {
    return ((input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return this.fetch(identity, url, init, meta);
    }) as typeof fetch;
  }

  /** The IP address servers see for this identity. */
  async exitIp(identity: string): Promise<string> {
    const t = this.tunnelFor(identity);
    if (t.exitIp) return t.exitIp;
    const res = await this.fetch(identity, this.opts.ipEchoUrl, {}, { kind: 'ip-echo' });
    const { ip } = (await res.json()) as { ip: string };
    const current = this.byIdentity.get(identity);
    if (current) current.exitIp = ip;
    return ip;
  }

  status() {
    const list = (t: Tunnel, role: string) => ({ id: t.id, role, identity: t.identity, pid: t.pid, mode: t.mode, ready: t.readyMs !== undefined, readyMs: t.readyMs, exitIp: t.exitIp, dead: t.dead });
    return [
      ...[...this.byIdentity.values()].map((t) => list(t, 'identity')),
      ...this.spareTunnels.map((t) => list(t, 'spare')),
    ];
  }

  pids(): number[] {
    return this.status().map((s) => s.pid).filter((p): p is number => typeof p === 'number');
  }

  shutdown() {
    this.closed = true;
    for (const t of [...this.byIdentity.values(), ...this.spareTunnels]) t.kill('shutdown');
    this.byIdentity.clear();
    this.spareTunnels = [];
  }
}

function isThrottled(r: RawResponse): boolean {
  if (r.status === 429) return true;
  if (r.status === 503 || r.status === 403) {
    const text = r.body.subarray(0, 2000).toString('utf8').toLowerCase();
    return /rate.?limit|too many|throttl|cloudflare|attention required|access denied/.test(text);
  }
  return false;
}

async function bodyToString(body: BodyInit | null | undefined): Promise<{ text?: string; b64?: string }> {
  if (body == null) return {};
  if (typeof body === 'string') return { text: body };
  if (body instanceof Uint8Array) return { b64: Buffer.from(body).toString('base64') };
  if (body instanceof ArrayBuffer) return { b64: Buffer.from(body).toString('base64') };
  if (body instanceof URLSearchParams) return { text: body.toString() };
  const buf = Buffer.from(await new Response(body as BodyInit).arrayBuffer());
  return { b64: buf.toString('base64') };
}

function headersToRecord(h: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  new Headers(h).forEach((v, k) => (out[k] = v));
  return out;
}
