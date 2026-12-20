import type { FlowKind } from './ledger.ts';

const RPC_KIND: Record<string, FlowKind> = {
  eth_getTransactionCount: 'nonce',
  eth_estimateGas: 'gas-estimate',
  eth_gasPrice: 'gas-estimate',
  eth_maxPriorityFeePerGas: 'gas-estimate',
  eth_feeHistory: 'gas-estimate',
  pm_isSponsorable: 'sponsor-check',
  eth_sendRawTransaction: 'broadcast',
  eth_getTransactionReceipt: 'receipt-poll',
  eth_getTransactionByHash: 'receipt-poll',
  pm_getSponsorTxByTxHash: 'receipt-poll',
  eth_getGaslessTransactionByHash: 'receipt-poll',
};

/** Pull the JSON-RPC method name(s) out of a request body, if it is one. */
export function rpcMethods(body: unknown): string[] {
  if (typeof body !== 'string' || !body.startsWith('{') && !body.startsWith('[')) return [];
  try {
    const parsed = JSON.parse(body);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr.map((m) => m?.method).filter((m): m is string => typeof m === 'string');
  } catch {
    return [];
  }
}

/**
 * Label a request by what it is for. JSON-RPC requests are labelled by method;
 * a batch takes the most sensitive label among its members.
 */
export function classify(url: string, body: unknown, hint?: FlowKind): { kind: FlowKind; method?: string } {
  const methods = rpcMethods(body);
  if (methods.length) {
    const order: FlowKind[] = ['broadcast', 'sponsor-check', 'gas-estimate', 'nonce', 'receipt-poll'];
    const kinds = methods.map((m) => RPC_KIND[m] ?? 'rpc-read');
    const kind = order.find((k) => kinds.includes(k)) ?? hint ?? 'rpc-read';
    return { kind: hint === 'rpc-proxy' ? 'rpc-proxy' : kind, method: methods.join(',') };
  }
  return { kind: hint ?? 'other' };
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
