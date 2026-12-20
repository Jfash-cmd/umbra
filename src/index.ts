import { http, type HttpTransportConfig } from 'viem';
import type { Pool } from './pool.ts';

export { Umbra, RpcError, type UmbraOptions, type TransferRequest, type TransferResult, type StepEvent, type SponsorPolicy } from './umbra.ts';
export { Pool, Tunnel, UmbraBlockedError, type PoolOptions, type PoolMode } from './pool.ts';
export { installGuard, guardSelfTest, UmbraLeakBlocked } from './guard.ts';
export { ledger, type FlowRecord, type FlowKind, type Route } from './ledger.ts';
export { NETWORKS, IDENTITY } from './config.ts';
export { buildReport } from './report.ts';

/**
 * A viem transport that sends every JSON-RPC request through an Umbra tunnel.
 *
 *   const client = createPublicClient({ chain: bscTestnet, transport: umbraTransport(pool, 'https://bsc-testnet-rpc.publicnode.com', 'my-agent') })
 */
export function umbraTransport(pool: Pool, url: string, identity: string, config: Omit<HttpTransportConfig, 'fetchFn'> = {}) {
  return http(url, { timeout: 120_000, retryCount: 0, ...config, fetchFn: pool.fetchFor(identity) });
}
