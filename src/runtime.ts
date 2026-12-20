/**
 * The Umbra runtime: guard + mixnet pool + comparison pool + wallet + report.
 * Shared by the daemon (UI + local RPC proxy) and the CLI commands.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';
import { installGuard, guardSelfTest } from './guard.ts';
import { ledger } from './ledger.ts';
import { Pool } from './pool.ts';
import { Umbra, type SponsorPolicy } from './umbra.ts';
import { IDENTITY } from './config.ts';
import { auditSockets, buildReport, type EchoResult } from './report.ts';

export const HOME = process.env.UMBRA_HOME ?? join(process.cwd(), '.umbra');

export interface Runtime {
  umbra: Umbra;
  naked: Umbra;
  wallet: { address: `0x${string}`; privateKey: Hex };
  lastEcho?: EchoResult;
  echo(): Promise<EchoResult>;
  report(): Promise<{ markdown: string; json: any; path: string }>;
  shutdown(): void;
}

function loadWallet() {
  mkdirSync(HOME, { recursive: true });
  const file = join(HOME, 'wallet.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as { address: `0x${string}`; privateKey: Hex };
  const privateKey = generatePrivateKey();
  const w = { address: privateKeyToAccount(privateKey).address, privateKey, note: 'Umbra demo wallet. TESTNET ONLY. Never put real funds here.' };
  writeFileSync(file, JSON.stringify(w, null, 2), { mode: 0o600 });
  return w;
}

export function sponsorFromEnv(): SponsorPolicy | undefined {
  const apiKey = process.env.UMBRA_MEGAFUEL_API_KEY;
  const policyUuid = process.env.UMBRA_MEGAFUEL_POLICY_UUID;
  return apiKey && policyUuid ? { apiKey, policyUuid } : undefined;
}

export function createRuntime(opts: { network?: string; warm?: boolean } = {}): Runtime {
  installGuard();
  ledger.persistTo(join(HOME, 'ledger.jsonl'));
  const network = (opts.network ?? process.env.UMBRA_NETWORK ?? 'bsc-testnet') as any;
  const sponsor = sponsorFromEnv();
  const umbra = new Umbra({ network, sponsor, pool: new Pool({ mode: 'mixnet' }) });
  const naked = new Umbra({ network, sponsor, pool: new Pool({ mode: 'naked', spares: 0 }) });
  const wallet = loadWallet();
  if (opts.warm !== false) umbra.warm(wallet.address);

  const rt: Runtime = {
    umbra, naked, wallet,
    async echo() {
      const ids = [IDENTITY.wallet(wallet.address), IDENTITY.broadcast, IDENTITY.observer, IDENTITY.public];
      const [clearnet, ...exits] = await Promise.allSettled([naked.pool.exitIp('control'), ...ids.map((i) => umbra.pool.exitIp(i))]);
      const result: EchoResult = {
        clearnetIp: clearnet.status === 'fulfilled' ? clearnet.value : undefined,
        identities: ids.map((identity, i) => {
          const r = exits[i];
          return { identity, tunnelId: umbra.pool.tunnelFor(identity).id, exitIp: r.status === 'fulfilled' ? r.value : undefined, error: r.status === 'rejected' ? String(r.reason?.message ?? r.reason) : undefined };
        }),
      };
      rt.lastEcho = result;
      return result;
    },
    async report() {
      const guard = await guardSelfTest();
      const workerPids = umbra.pool.pids();
      const sockets = await auditSockets([{ pid: process.pid, label: 'runtime' }, ...workerPids.map((pid) => ({ pid, label: 'tunnel' }))]);
      const { markdown, json } = buildReport({
        network: umbra.net.name, flows: ledger.flows, rotations: ledger.rotations, guard, echo: rt.lastEcho, sockets,
        runtimePid: process.pid, workerPids,
      });
      const dir = join(process.cwd(), 'reports');
      mkdirSync(dir, { recursive: true });
      const path = join(dir, 'routing-report.md');
      writeFileSync(path, markdown);
      writeFileSync(join(dir, 'routing-report.json'), JSON.stringify(json, null, 2));
      return { markdown, json, path };
    },
    shutdown() {
      umbra.close();
      naked.close();
      umbra.pool.shutdown();
      naked.pool.shutdown();
    },
  };
  return rt;
}
