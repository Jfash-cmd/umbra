#!/usr/bin/env node
/**
 * umbra daemon     start the wallet UI + local RPC proxy on http://127.0.0.1:7077
 * umbra selftest   prove nothing can leave the runtime outside the mixnet
 * umbra bench [n]  measure every flow through the mixnet and directly, then write the routing report
 */
import { formatEther } from 'viem';
import { guardSelfTest } from '../src/guard.ts';
import { createRuntime } from '../src/runtime.ts';
import { IDENTITY } from '../src/config.ts';
import type { Umbra } from '../src/umbra.ts';

const [cmd = 'help', arg] = process.argv.slice(2);
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s]`, ...a);

async function main() {
  if (cmd === 'daemon') {
    const { startDaemon } = await import('../src/daemon.ts');
    const { port, rt } = await startDaemon();
    console.log(`\n  Umbra Wallet   http://127.0.0.1:${port}`);
    console.log(`  RPC proxy      http://127.0.0.1:${port}/rpc/${rt.umbra.net.chainId}  (point any wallet or agent here)`);
    console.log(`  Wallet         ${rt.wallet.address}  (${rt.umbra.net.name}, testnet only)`);
    console.log(`  Sponsorship    ${rt.umbra.sponsor ? 'private MegaFuel policy' : 'public MegaFuel policies (set UMBRA_MEGAFUEL_API_KEY + UMBRA_MEGAFUEL_POLICY_UUID for your own)'}\n`);
    console.log('  Starting Nym tunnels in the background...');
    return;
  }

  if (cmd === 'selftest') {
    const rt = createRuntime();
    log('guard: trying to leak through every Node network API...');
    const results = await guardSelfTest();
    for (const r of results) log(`  ${r.blocked ? 'BLOCKED' : 'LEAKED '}  ${r.vector}`);
    const ok = results.every((r) => r.blocked);
    log(ok ? 'guard OK: the runtime cannot reach the network directly' : 'GUARD FAILED');
    log('mixnet: one request per identity through its own tunnel (setup takes ~10-30 s)...');
    const echo = await rt.echo();
    log(`  direct IP           ${echo.clearnetIp?.replace(/\.\d+\.\d+$/, '.x.x')}`);
    for (const i of echo.identities) log(`  ${i.identity.padEnd(20).slice(0, 20)} ${i.exitIp ?? 'ERROR ' + i.error}`);
    const block = await rt.umbra.blockNumber().catch((e) => `error: ${e.message}`);
    log(`  BSC testnet block over the mixnet: ${block}`);
    const r = await rt.report();
    log(`report written to ${r.path}`);
    rt.shutdown();
    process.exit(ok ? 0 : 1);
  }

  if (cmd === 'bench') {
    const n = Number(arg ?? 5);
    const rt = createRuntime();
    log(`wallet ${rt.wallet.address}`);
    log('waiting for tunnels...');
    await rt.echo();
    log('tunnels up. measuring every flow, mixnet then direct, %d rounds', n);
    for (let i = 1; i <= n; i++) {
      for (const u of [rt.umbra, rt.naked]) {
        const label = u.mode === 'mixnet' ? 'mixnet' : 'direct';
        const results = await benchRound(u, rt.wallet.address);
        log(`round ${i} ${label.padEnd(6)} ${results.join('  ')}`);
      }
    }
    const r = await rt.report();
    log(`routing report written to ${r.path}`);
    rt.shutdown();
    process.exit(0);
  }

  console.log(`usage: umbra <daemon|selftest|bench [rounds]>`);
}

async function benchRound(u: Umbra, address: string): Promise<string[]> {
  const out: string[] = [];
  const time = async (name: string, fn: () => Promise<unknown>) => {
    const t = Date.now();
    try {
      await fn();
      out.push(`${name} ${((Date.now() - t) / 1000).toFixed(1)}s`);
    } catch (e: any) {
      out.push(`${name} FAIL(${String(e?.message ?? e).slice(0, 40)})`);
    }
  };
  const wallet = IDENTITY.wallet(address);
  await time('balance', async () => formatEther(await u.getBalance(address)));
  await time('nonce', () => u.rpc(wallet, 'eth_getTransactionCount', [address, 'pending']));
  await time('gas', () => u.rpc(wallet, 'eth_estimateGas', [{ from: address, to: address, value: '0x0' }]));
  await time('sponsor', () => u.rpc(wallet, 'pm_isSponsorable', [{ from: address, to: address, value: '0x0', data: '0x', gas: '0x5208' }], { url: u.net.paymasterUrl }));
  await time('receipt', () => u.rpc(IDENTITY.observer, 'eth_getTransactionReceipt', ['0x' + '0'.repeat(64)]));
  await time('price', () => u.bnbPrice());
  await time('name', () => u.resolveName('spaceid.bnb'));
  return out;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
