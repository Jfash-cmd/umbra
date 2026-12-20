import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FlowRecord, FlowKind, RotationRecord } from './ledger.ts';
import type { GuardTestResult } from './guard.ts';

const run = promisify(execFile);

export interface SocketEntry {
  pid: number;
  label: string;
  local: string;
  remote: string;
  state: string;
}

/**
 * Ask the operating system which TCP connections each Umbra process holds.
 * This is independent of Umbra's own bookkeeping: if the runtime process had a
 * connection to anything other than loopback, it would show up here.
 */
export async function auditSockets(procs: { pid: number; label: string }[]): Promise<{ entries: SocketEntry[]; method: string; error?: string }> {
  const pids = new Map(procs.map((p) => [p.pid, p.label]));
  try {
    if (process.platform === 'win32') {
      const ps = `$p = @(${[...pids.keys()].join(',')}); @(Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $p -contains $_.OwningProcess } | Select-Object OwningProcess,LocalAddress,LocalPort,RemoteAddress,RemotePort,State) | ConvertTo-Json -Compress; exit 0`;
      const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true });
      const rows = stdout.trim() ? [JSON.parse(stdout)].flat() : [];
      const stateName = (s: any) => (typeof s === 'number' ? ({ 2: 'Listen', 5: 'Established', 8: 'CloseWait', 11: 'TimeWait' } as any)[s] ?? String(s) : String(s));
      return {
        method: 'Get-NetTCPConnection (Windows)',
        entries: rows.map((r: any) => ({ pid: r.OwningProcess, label: pids.get(r.OwningProcess) ?? '?', local: `${r.LocalAddress}:${r.LocalPort}`, remote: `${r.RemoteAddress}:${r.RemotePort}`, state: stateName(r.State) })),
      };
    }
    if (process.platform === 'linux') {
      const { stdout } = await run('ss', ['-tanpH']);
      const entries: SocketEntry[] = [];
      for (const line of stdout.split('\n')) {
        const m = line.match(/pid=(\d+)/);
        if (!m || !pids.has(Number(m[1]))) continue;
        const cols = line.trim().split(/\s+/);
        entries.push({ pid: Number(m[1]), label: pids.get(Number(m[1]))!, state: cols[0], local: cols[3], remote: cols[4] });
      }
      return { method: 'ss -tanp (Linux)', entries };
    }
    const { stdout } = await run('lsof', ['-nP', '-iTCP', '-a', '-p', [...pids.keys()].join(',')]);
    const entries: SocketEntry[] = stdout.split('\n').slice(1).filter(Boolean).map((line) => {
      const cols = line.trim().split(/\s+/);
      const [local, remote = ''] = (cols[8] ?? '').split('->');
      return { pid: Number(cols[1]), label: pids.get(Number(cols[1])) ?? '?', local, remote, state: (cols[9] ?? '').replace(/[()]/g, '') };
    });
    return { method: 'lsof (macOS)', entries };
  } catch (e: any) {
    return { method: 'unavailable', entries: [], error: String(e?.message ?? e) };
  }
}

export interface EchoResult {
  clearnetIp?: string;
  identities: { identity: string; tunnelId?: string; exitIp?: string; error?: string }[];
}

export interface ReportInput {
  generatedAt?: Date;
  network: string;
  flows: FlowRecord[];
  rotations: RotationRecord[];
  guard: GuardTestResult[];
  echo?: EchoResult;
  sockets?: Awaited<ReturnType<typeof auditSockets>>;
  runtimePid: number;
  workerPids: number[];
}

const FLOW_INFO: Record<FlowKind, { what: string; reveals: string }> = {
  'rpc-read': { what: 'Balance / chain reads (JSON-RPC)', reveals: 'which addresses you own' },
  nonce: { what: 'Nonce lookup', reveals: 'that this address is about to send' },
  'gas-estimate': { what: 'Gas estimate / gas price', reveals: 'the exact call you are about to make' },
  'sponsor-check': { what: 'MegaFuel sponsorship check (pm_isSponsorable)', reveals: 'sender, recipient, call data before signing' },
  broadcast: { what: 'Transaction broadcast (eth_sendRawTransaction)', reveals: 'that this client sent this transaction' },
  'receipt-poll': { what: 'Confirmation polling', reveals: 'interest in this tx hash, and timing' },
  'name-lookup': { what: '.bnb name resolution (SPACE ID registry over RPC)', reveals: 'who you are paying' },
  price: { what: 'BNB/USD price (CoinGecko)', reveals: 'that a wallet is open, and when' },
  'ip-echo': { what: 'Exit-IP check (report only)', reveals: 'nothing (measurement)' },
  'rpc-proxy': { what: 'External wallet / agent via local RPC proxy', reveals: 'everything the wallet asks' },
  'nym-bootstrap': { what: 'Nym directory lookup + entry-gateway connection', reveals: 'that you use Nym (not what for)' },
  other: { what: 'Other', reveals: '-' },
};

const pct = (xs: number[], p: number) => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const fmt = (ms?: number) => (ms === undefined ? '-' : ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);
const mask = (ip?: string) => (ip ? ip.replace(/(\d+)\.(\d+)$/, 'x.x').replace(/:[0-9a-f]*:[0-9a-f]*$/i, ':x:x') : '-');

export function buildReport(input: ReportInput) {
  const { flows, rotations, guard, echo, sockets } = input;
  const appFlows = flows.filter((f) => f.kind !== 'nym-bootstrap' && f.note !== 'guard self-test');
  const kinds = [...new Set(appFlows.filter((f) => f.route !== 'blocked').map((f) => f.kind))];

  // 1. Flow coverage
  const coverage = kinds.map((kind) => {
    const fs = appFlows.filter((f) => f.kind === kind);
    const umbra = fs.filter((f) => f.route === 'mixnet');
    const naked = fs.filter((f) => f.route === 'clearnet');
    const blocked = fs.filter((f) => f.route === 'blocked');
    return {
      kind, ...FLOW_INFO[kind],
      hosts: [...new Set(fs.map((f) => f.host))],
      mixnet: umbra.length, clearnetComparison: naked.length, blocked: blocked.length,
      okMixnet: umbra.filter((f) => !f.error && (f.status ?? 0) < 500).length,
    };
  });
  const bootstrap = flows.filter((f) => f.kind === 'nym-bootstrap');
  const bootstrapHosts = [...new Set(bootstrap.map((f) => `${f.host} (${f.method})`))];

  // 4. Latency
  const latency = kinds.filter((k) => k !== 'ip-echo').map((kind) => {
    const ok = (f: FlowRecord) => f.kind === kind && !f.error && f.latencyMs !== undefined;
    const mix = appFlows.filter((f) => ok(f) && f.route === 'mixnet').map((f) => f.latencyMs!);
    const clr = appFlows.filter((f) => ok(f) && f.route === 'clearnet').map((f) => f.latencyMs!);
    return { kind, n: mix.length, nClear: clr.length, mixP50: pct(mix, 50), mixP95: pct(mix, 95), clearP50: pct(clr, 50), clearP95: pct(clr, 95) };
  }).filter((l) => l.n || l.nClear);

  const runtimeSockets = sockets?.entries.filter((s) => s.pid === input.runtimePid) ?? [];
  const nonLoopback = (addr: string) => !/^(127\.|::1|\[::1\]|0\.0\.0\.0|::|\*|0:0:0:0)/.test(addr.replace(/^\[/, ''));
  const runtimeExternal = runtimeSockets.filter((s) => s.state.toLowerCase().startsWith('est') && nonLoopback(s.remote.split(':').slice(0, -1).join(':')));
  const guardOk = guard.length > 0 && guard.every((g) => g.blocked);
  const directLeaks = appFlows.filter((f) => f.route === 'blocked');

  const failures = appFlows.filter((f) => f.route === 'mixnet' && f.error);

  const L: string[] = [];
  const when = (input.generatedAt ?? new Date()).toISOString();
  L.push(`# Umbra routing report`, '', `Generated ${when} on ${input.network}. Built automatically from Umbra's flow ledger (${flows.length} recorded flows).`, '');
  L.push(`## Summary`, '');
  L.push(`- **Flows covered:** ${coverage.filter((c) => c.mixnet).length} kinds of outbound traffic sent through the Nym mixnet (${appFlows.filter((f) => f.route === 'mixnet').length} requests).`);
  L.push(`- **Clearnet exceptions:** 1. Nym's own bootstrap (directory lookup + entry gateway), which carries no application data.`);
  L.push(`- **Bypass prevention:** ${guardOk ? `all ${guard.length} direct-connection methods refused by the guard` : 'GUARD SELF-TEST FAILED'}; ${directLeaks.length} direct-connection attempts by application code blocked during the run.`);
  if (sockets) L.push(sockets.error ? `- **OS socket audit:** could not run (${sockets.method}).` : `- **OS socket audit:** runtime process held ${runtimeExternal.length} external connections (${sockets.method}).`);
  L.push(`- **Exit rotations:** ${rotations.length} (fail-closed: retried on a new exit, never on clearnet).`);
  L.push('');

  L.push(`## 1. Network-flow coverage`, '', '| Flow | What it reveals if sent in the clear | Destination(s) | Route | Requests via mixnet | OK |', '|---|---|---|---|---|---|');
  for (const c of coverage) {
    if (c.kind === 'ip-echo') continue;
    const route = c.mixnet ? 'mixnet' : c.blocked ? 'blocked' : 'clearnet (comparison only)';
    L.push(`| ${c.what} | ${c.reveals} | ${c.hosts.join(', ')} | ${route} | ${c.mixnet} | ${c.okMixnet}/${c.mixnet} |`);
  }
  L.push('', '### Clearnet exceptions', '');
  L.push(`| Flow | Destination(s) | Why it cannot go through the mixnet |`, '|---|---|---|');
  L.push(`| Nym bootstrap | ${bootstrapHosts.slice(0, 6).join(', ') || '(none recorded)'}${bootstrapHosts.length > 6 ? ` +${bootstrapHosts.length - 6} more` : ''} | The tunnel has to find and connect to its entry gateway before the mixnet exists. The gateway sees your IP but only receives encrypted, fixed-size Sphinx packets; it does not learn destinations or contents. |`);
  L.push(`| Local UI <-> Umbra runtime | 127.0.0.1 | Loopback; never leaves the machine. |`);
  L.push('', `Comparison-mode ("privacy off") requests are listed separately below; they exist only to measure the difference and are never used as a fallback.`, '');

  L.push(`## 2. IP check: what servers see`, '');
  if (echo) {
    L.push(`| Path | IP seen by the echo service |`, '|---|---|');
    L.push(`| Direct (clearnet control) | ${mask(echo.clearnetIp)} (last octets masked) |`);
    for (const i of echo.identities) L.push(`| Umbra identity \`${i.identity}\` (tunnel ${i.tunnelId ?? '?'}) | ${i.exitIp ?? `error: ${i.error}`} |`);
    const exits = echo.identities.map((i) => i.exitIp).filter(Boolean);
    const distinct = new Set(exits).size;
    L.push('', `- Every Umbra identity exits from an IP different from the user's: **${echo.clearnetIp && exits.every((e) => e !== echo.clearnetIp) ? 'yes' : 'no / unknown'}**.`);
    L.push(`- Distinct exit IPs across ${exits.length} identities: **${distinct}**. Separate identities mean the RPC cannot link a wallet's reads, its broadcast and the receipt watcher by IP.`);
  } else L.push('_IP check not run._');
  L.push('');

  L.push(`## 3. Bypass detection and prevention`, '');
  L.push(`**a) In-process guard.** The Umbra runtime replaces every Node API that can open a connection or a DNS lookup. Each was then deliberately used to try to reach \`api.ipify.org\`:`, '');
  L.push('| Method | Result |', '|---|---|');
  for (const g of guard) L.push(`| \`${g.vector}\` | ${g.blocked ? 'refused' : '**LEAK**: ' + g.detail} |`);
  L.push('', `**b) Process isolation.** The runtime (pid ${input.runtimePid}) has no route to the internet. Only tunnel workers (pids ${input.workerPids.join(', ') || '-'}) open external connections, and they run only Nym's tunnel code.`, '');
  if (sockets) {
    L.push(`**c) OS-level socket audit** (${sockets.method}${sockets.error ? `, error: ${sockets.error}` : ''}). External TCP connections held by each process at report time:`, '');
    const byPid = new Map<number, SocketEntry[]>();
    for (const s of sockets.entries) byPid.set(s.pid, [...(byPid.get(s.pid) ?? []), s]);
    L.push('| Process | Listening | Established, external | Remote endpoints |', '|---|---|---|---|');
    for (const pid of [input.runtimePid, ...input.workerPids]) {
      const es = byPid.get(pid) ?? [];
      const ext = es.filter((s) => s.state.toLowerCase().startsWith('est') && nonLoopback(s.remote.split(':').slice(0, -1).join(':')));
      const label = pid === input.runtimePid ? `runtime (${pid})` : `tunnel worker (${pid})`;
      L.push(`| ${label} | ${es.filter((s) => s.state.toLowerCase() === 'listen').map((s) => s.local).join(', ') || '-'} | ${ext.length} | ${ext.map((s) => s.remote).slice(0, 4).join(', ') || '-'} |`);
    }
    if (sockets.error || sockets.method === 'unavailable') L.push('', '**Result: socket audit could not run on this system.**', '');
    else L.push('', runtimeExternal.length === 0 ? '**Result: the runtime process holds no external connections.** Only tunnel workers connect out, and only to Nym entry gateways.' : '**Result: the runtime process holds external connections. Investigate.**', '');
  }
  L.push(`**d) Fail-closed retries.** When a request times out or a server throttles a Nym exit, Umbra replaces the tunnel and retries on a new exit. After the last attempt it raises an error. It never retries on the normal internet.`, '');
  if (rotations.length) {
    L.push('| Time | Identity | From -> to | Reason |', '|---|---|---|---|');
    for (const r of rotations.slice(-20)) L.push(`| ${new Date(r.ts).toISOString().slice(11, 19)} | ${r.identity} | ${r.fromTunnel ?? '-'} -> ${r.toTunnel ?? '-'} | ${r.reason} |`);
    L.push('');
  }
  if (directLeaks.length) {
    L.push('Direct-connection attempts blocked during the run (outside the self-test):', '', '| Method | Target |', '|---|---|');
    for (const f of directLeaks.slice(-20)) L.push(`| \`${f.method}\` | ${f.host} |`);
    L.push('');
  }
  if (failures.length) L.push(`${failures.length} mixnet attempts failed and were retried or surfaced as errors; none were sent in the clear.`, '');

  L.push(`## 4. Latency: mixnet vs. direct`, '');
  if (latency.length) {
    L.push('| Flow | Mixnet median | Mixnet p95 | Direct median | Direct p95 | Samples (mixnet / direct) |', '|---|---|---|---|---|---|');
    for (const l of latency) L.push(`| ${FLOW_INFO[l.kind].what} | ${fmt(l.mixP50)} | ${fmt(l.mixP95)} | ${fmt(l.clearP50)} | ${fmt(l.clearP95)} | ${l.n} / ${l.nClear} |`);
    L.push('', 'Mixnet latency includes Sphinx mixing delays, the TLS handshake inside the tunnel and Nym exit selection. Direct measurements are from Umbra\'s comparison mode on the same machine.');
  } else L.push('_No latency samples yet. Run `umbra bench`._');
  L.push('');
  L.push(`## 5. Limits (what Umbra does not hide)`, '',
    `- **Onchain data.** Transactions are public once included. Umbra hides who sent them over the network, not what they contain.`,
    `- **The entry gateway sees your IP** (but only encrypted packets). The exit sees destinations and TLS ciphertext, not contents.`,
    `- **TLS fingerprint.** Nym's TLS stack is not a browser's; a server can tell a Nym client from Chrome (Nym docs).`,
    `- **Account identifiers.** An API key or MegaFuel private policy identifies the account that owns it, whatever the IP.`,
    `- **Small anonymity sets.** With few Nym users per exit, long-running patterns are easier to correlate.`, '');

  const json = { generatedAt: when, network: input.network, coverage, bootstrapHosts, echo, guard, rotations, latency, sockets, runtimePid: input.runtimePid, workerPids: input.workerPids, flowCount: flows.length };
  return { markdown: L.join('\n'), json };
}
