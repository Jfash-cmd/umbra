import { setupMixTunnel, mixFetch } from '@nymproject/mix-fetch';
import { mixDNS } from '@nymproject/mix-dns';
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now()-t0)/1000).toFixed(1)}s]`, ...a);
async function attempt(name, fn, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    const t = Date.now();
    try { const v = await fn(); log(`OK ${name} try${i} ${Date.now()-t}ms`, String(v).slice(0,160)); return; }
    catch (e) { log(`FAIL ${name} try${i} ${Date.now()-t}ms`, String(e?.message||e)); }
  }
}
await setupMixTunnel({ connectTimeoutMs: 90000, dnsTimeoutMs: 30000 });
log('ready');
await attempt('dns example.com', () => mixDNS('example.com'));
await attempt('http example.com', async () => (await mixFetch('http://example.com/')).status);
await attempt('https ipify', async () => (await mixFetch('https://api.ipify.org?format=json')).text());
await attempt('bsc testnet rpc', async () => { const r = await mixFetch('https://bsc-testnet-rpc.publicnode.com', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_blockNumber',params:[]})}); return r.status + ' ' + await r.text(); });
process.exit(0);
