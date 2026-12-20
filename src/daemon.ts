/**
 * Local daemon: serves the Umbra Wallet UI and a local JSON-RPC proxy on
 * 127.0.0.1. The browser talks only to this process (loopback); this process
 * talks only to its tunnel workers.
 */
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatEther, parseEther } from 'viem';
import { ledger } from './ledger.ts';
import { guardSelfTest } from './guard.ts';
import { createRuntime } from './runtime.ts';
import { IDENTITY, NETWORKS } from './config.ts';
import type { Umbra } from './umbra.ts';

const UI_DIR = fileURLToPath(new URL('../ui/', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export async function startDaemon(port = Number(process.env.UMBRA_PORT ?? 7077)) {
  const rt = createRuntime();
  const clients = new Set<http.ServerResponse>();
  const broadcast = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };
  ledger.on('flow', (f) => broadcast('flow', f));
  ledger.on('rotation', (r) => broadcast('rotation', r));
  for (const u of [rt.umbra, rt.naked]) u.on('step', (s) => broadcast('step', { ...s, privacy: u.mode === 'mixnet' }));
  setInterval(() => broadcast('tunnels', rt.umbra.pool.status()), 2_000).unref();

  const pick = (privacy: unknown): Umbra => (privacy === false ? rt.naked : rt.umbra);
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  const server = http.createServer(async (req, res) => {
    try {
      // DNS-rebinding protection: only answer to our own loopback names.
      if (!allowedHosts.has(req.headers.host ?? '')) return send(res, 421, { error: 'wrong host' });
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

      // Local JSON-RPC proxy: point any wallet or agent at http://127.0.0.1:7077/rpc/97
      const rpcMatch = url.pathname.match(/^\/rpc\/(\d+)$/);
      if (rpcMatch) {
        res.setHeader('access-control-allow-origin', '*');
        res.setHeader('access-control-allow-headers', 'content-type');
        if (req.method === 'OPTIONS') return send(res, 204);
        if (req.method !== 'POST') return send(res, 405, { error: 'POST JSON-RPC here' });
        const net = Object.values(NETWORKS).find((n) => n.chainId === Number(rpcMatch[1]));
        if (!net) return send(res, 404, { error: 'unknown chain id' });
        const body = await readBody(req);
        let lastErr = '';
        for (const target of net.rpcUrls) {
          try {
            const upstream = await rt.umbra.pool.fetch(IDENTITY.proxy, target, { method: 'POST', headers: { 'content-type': 'application/json' }, body }, { kind: 'rpc-proxy' });
            res.writeHead(upstream.status, { 'content-type': 'application/json' });
            return res.end(Buffer.from(await upstream.arrayBuffer()));
          } catch (e: any) {
            lastErr = String(e?.message ?? e);
          }
        }
        return send(res, 502, { jsonrpc: '2.0', id: null, error: { code: -32603, message: `Umbra: ${lastErr}` } });
      }

      if (url.pathname.startsWith('/api/')) {
        // CSRF protection: API calls must come from our own page.
        const origin = req.headers.origin;
        if (req.method !== 'GET' && (req.headers['x-umbra'] !== '1' || (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ''))))) {
          return send(res, 403, { error: 'forbidden' });
        }
        return await api(url.pathname, req, res);
      }

      // Static UI
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const path = join(UI_DIR, file);
      if (!path.startsWith(UI_DIR) || !existsSync(path)) return send(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      res.end(readFileSync(path));
    } catch (e: any) {
      send(res, 500, { error: String(e?.message ?? e) });
    }
  });

  async function api(path: string, req: http.IncomingMessage, res: http.ServerResponse) {
    if (path === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ flows: ledger.flows.slice(-200), rotations: ledger.rotations.slice(-50), tunnels: rt.umbra.pool.status() })}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (path === '/api/state') {
      return send(res, 200, {
        address: rt.wallet.address, network: rt.umbra.net.name, chainId: rt.umbra.net.chainId, symbol: rt.umbra.net.nativeSymbol,
        explorer: rt.umbra.net.explorer, sponsorPolicy: !!rt.umbra.sponsor, tunnels: rt.umbra.pool.status(), rpcProxy: `http://127.0.0.1:${port}/rpc/${rt.umbra.net.chainId}`,
      });
    }
    const body = req.method === 'POST' ? JSON.parse((await readBody(req)) || '{}') : {};
    if (path === '/api/balance') {
      const u = pick(body.privacy);
      const [bal, price] = await Promise.allSettled([u.getBalance(rt.wallet.address), u.bnbPrice()]);
      return send(res, 200, {
        balance: bal.status === 'fulfilled' ? formatEther(bal.value) : null,
        balanceError: bal.status === 'rejected' ? String(bal.reason?.message ?? bal.reason) : undefined,
        usd: price.status === 'fulfilled' ? price.value : null,
      });
    }
    if (path === '/api/resolve') {
      const u = pick(body.privacy);
      return send(res, 200, { name: body.name, address: (await u.resolveName(String(body.name))) ?? null });
    }
    if (path === '/api/send') {
      const u = pick(body.privacy);
      try {
        const result = await u.transfer({ privateKey: rt.wallet.privateKey, to: String(body.to), value: parseEther(String(body.amount ?? '0')), sponsored: body.sponsored !== false });
        return send(res, 200, result);
      } catch (e: any) {
        return send(res, 200, { error: String(e?.message ?? e) });
      }
    }
    if (path === '/api/echo') return send(res, 200, await rt.echo());
    if (path === '/api/guard') return send(res, 200, await guardSelfTest());
    if (path === '/api/report') {
      const r = await rt.report();
      return send(res, 200, { markdown: r.markdown, path: r.path });
    }
    if (path === '/api/clear') {
      ledger.clear();
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'unknown endpoint' });
  }

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const shutdown = () => {
    rt.shutdown();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return { port, rt, server };
}

function send(res: http.ServerResponse, status: number, body?: unknown) {
  if (body === undefined) {
    res.writeHead(status);
    return res.end();
  }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
