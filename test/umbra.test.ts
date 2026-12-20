import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { classify } from '../src/classify.ts';
import { installGuard, guardSelfTest } from '../src/guard.ts';
import { ledger } from '../src/ledger.ts';
import { Pool, UmbraBlockedError } from '../src/pool.ts';
import { buildReport } from '../src/report.ts';

test('classify labels JSON-RPC by method, most sensitive first in a batch', () => {
  const body = (m: string) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: m, params: [] });
  assert.equal(classify('https://x', body('eth_sendRawTransaction')).kind, 'broadcast');
  assert.equal(classify('https://x', body('pm_isSponsorable')).kind, 'sponsor-check');
  assert.equal(classify('https://x', body('eth_getBalance')).kind, 'rpc-read');
  const batch = JSON.stringify([{ method: 'eth_getBalance' }, { method: 'eth_estimateGas' }]);
  assert.equal(classify('https://x', batch).kind, 'gas-estimate');
  assert.equal(classify('https://api.coingecko.com/x', undefined, 'price').kind, 'price');
});

test('guard refuses every direct network API', async () => {
  installGuard();
  const results = await guardSelfTest();
  for (const r of results) assert.ok(r.blocked, `${r.vector} was not blocked: ${r.detail}`);
  await assert.rejects(() => fetch('https://example.com'), /Umbra blocked/);
});

test('mixnet pool refuses plain HTTP (the exit could read it)', async () => {
  const pool = new Pool({ mode: 'mixnet', spares: 0 });
  await assert.rejects(() => pool.fetch('x', 'http://example.com/'), UmbraBlockedError);
  pool.shutdown();
});

// A local server that throttles: the pool must rotate to a fresh tunnel each
// time and never try any other path. Uses comparison-mode workers, which reach
// loopback directly, so the test needs no mixnet.
test('throttled requests rotate to a new tunnel, then give up without leaking', async () => {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits++;
    res.writeHead(hits < 3 ? 429 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ hits }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  const pool = new Pool({ mode: 'naked', spares: 0, maxAttempts: 3, readyTimeoutMs: 20_000 });
  ledger.clear();
  const res = await pool.fetch('agent', `http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { hits: 3 });
  assert.equal(ledger.rotations.length, 2, 'two rotations after two 429s');
  const tunnels = new Set(ledger.flows.filter((f) => f.identity === 'agent').map((f) => f.tunnelId));
  assert.equal(tunnels.size, 3, 'each attempt used a different tunnel');

  // Always throttled: after maxAttempts the pool throws instead of trying elsewhere.
  hits = -100;
  const res2 = await pool.fetch('agent', `http://127.0.0.1:${port}/`);
  assert.equal(res2.status, 429, 'last answer is surfaced, not retried on another path');
  pool.shutdown();
  server.close();
});

test('dead tunnels surface UmbraBlockedError after all attempts', async () => {
  const pool = new Pool({ mode: 'naked', spares: 0, maxAttempts: 2, requestTimeoutMs: 3_000, readyTimeoutMs: 20_000 });
  // Port 1 on loopback refuses connections: every attempt fails.
  await assert.rejects(() => pool.fetch('agent', 'http://127.0.0.1:1/'), (e: any) => e instanceof UmbraBlockedError && /Nothing was sent outside the mixnet/.test(e.message));
  pool.shutdown();
});

test('report lists flows, exceptions and guard results', () => {
  const now = Date.now();
  const { markdown, json } = buildReport({
    network: 'test', runtimePid: 1, workerPids: [2],
    flows: [
      { id: 1, ts: now, kind: 'broadcast', route: 'mixnet', host: 'rpc.example', latencyMs: 4000, status: 200 },
      { id: 2, ts: now, kind: 'broadcast', route: 'clearnet', host: 'rpc.example', latencyMs: 200, status: 200 },
      { id: 3, ts: now, kind: 'nym-bootstrap', route: 'clearnet', host: 'gw.example:9001', method: 'nym-gateway' },
    ],
    rotations: [],
    guard: [{ vector: 'fetch', target: 'x', blocked: true, detail: '' }],
    echo: { clearnetIp: '1.2.3.4', identities: [{ identity: 'broadcast', exitIp: '5.6.7.8' }] },
  });
  assert.match(markdown, /Transaction broadcast/);
  assert.match(markdown, /gw\.example:9001/);
  assert.match(markdown, /1\.2\.x\.x/);
  assert.equal(json.latency[0].mixP50, 4000);
});

after(() => setTimeout(() => process.exit(0), 50));
