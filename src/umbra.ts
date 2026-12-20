import { EventEmitter } from 'node:events';
import { encodeFunctionData, decodeFunctionResult, formatGwei, parseAbi, type Hex, type Address } from 'viem';
import { namehash, normalize } from 'viem/ens';
import { privateKeyToAccount } from 'viem/accounts';
import { Pool, UmbraBlockedError, type PoolMode } from './pool.ts';
import { NETWORKS, SPACE_ID, PRICE_URL, IDENTITY, type NetworkConfig } from './config.ts';
import type { FlowKind } from './ledger.ts';

export interface SponsorPolicy {
  /** MegaNode API key (for the private-policy endpoint). */
  apiKey: string;
  /** MegaFuel policy UUID, sent as X-MegaFuel-Policy-Uuid. */
  policyUuid: string;
}

export interface UmbraOptions {
  network?: keyof typeof NETWORKS | NetworkConfig;
  /** 'mixnet' (default) or 'naked' for the side-by-side comparison. */
  mode?: PoolMode;
  /** Optional private MegaFuel policy. Without it, public policies are tried. */
  sponsor?: SponsorPolicy;
  /** Reuse an existing pool (lets several clients share tunnels). */
  pool?: Pool;
  /** Wallet name sent to MegaFuel, as NodeReal asks wallets to do. */
  userAgent?: string;
}

export type StepName = 'resolve-name' | 'nonce' | 'gas-estimate' | 'sponsor-check' | 'sign' | 'broadcast' | 'confirm';
export interface StepEvent {
  step: StepName;
  status: 'running' | 'done' | 'skipped' | 'error';
  detail?: string;
  ms?: number;
  identity?: string;
}

export interface TransferRequest {
  privateKey: Hex;
  /** 0x address or a .bnb name. */
  to: string;
  /** Amount in wei. */
  value: bigint;
  /** Try MegaFuel sponsorship first (default true). */
  sponsored?: boolean;
  data?: Hex;
  onStep?: (e: StepEvent) => void;
}

export interface TransferResult {
  hash: Hex;
  from: Address;
  to: Address;
  sponsored: boolean;
  status: 'success' | 'reverted' | 'pending';
  blockNumber?: number;
  explorerUrl: string;
}

const REGISTRY_ABI = parseAbi(['function resolver(bytes32 node) view returns (address)']);
const RESOLVER_ABI = parseAbi(['function addr(bytes32 node) view returns (address)']);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (min: number, max: number) => min + Math.random() * (max - min);

/**
 * Umbra client: private BNB Chain transactions over the Nym mixnet.
 *
 * Every hop of a transaction (nonce, gas estimate, MegaFuel sponsorship check,
 * broadcast, confirmation, name lookup, price) goes through a Nym tunnel, and
 * different hops use different tunnels so no single server can stitch the
 * whole journey together by exit IP.
 */
export class Umbra extends EventEmitter {
  readonly net: NetworkConfig;
  readonly pool: Pool;
  readonly sponsor?: SponsorPolicy;
  private ownsPool: boolean;
  private rpcIndex = 0;
  private userAgent: string;

  constructor(opts: UmbraOptions = {}) {
    super();
    this.net = typeof opts.network === 'object' ? opts.network : NETWORKS[opts.network ?? 'bsc-testnet'];
    if (!this.net) throw new Error(`unknown network ${String(opts.network)}`);
    this.pool = opts.pool ?? new Pool({ mode: opts.mode });
    this.ownsPool = !opts.pool;
    this.sponsor = opts.sponsor;
    this.userAgent = opts.userAgent ?? 'Umbra/0.1.0';
  }

  get mode() {
    return this.pool.mode;
  }

  /**
   * Start the tunnels a transfer will need, then open each tunnel's connection
   * to the servers it will talk to, so the first real request is not slow.
   * Warm-up requests are content-free (eth_chainId) and spread over random
   * delays, so they do not line the identities up in time.
   */
  warm(walletAddress?: string) {
    const ids: string[] = [IDENTITY.broadcast, IDENTITY.observer, IDENTITY.public];
    if (walletAddress) ids.unshift(IDENTITY.wallet(walletAddress));
    this.pool.warm(ids);
    if (this.mode !== 'mixnet') return;
    const pm = this.paymaster();
    const plan: [string, string | undefined][] = [
      [IDENTITY.broadcast, undefined], [IDENTITY.broadcast, pm.url], [IDENTITY.observer, undefined],
    ];
    if (walletAddress) plan.push([IDENTITY.wallet(walletAddress), undefined], [IDENTITY.wallet(walletAddress), pm.url]);
    for (const [identity, url] of plan) {
      this.pool.tunnelFor(identity).ready
        .then(() => sleep(jitter(0, 15_000)))
        .then(() => this.rpc(identity, 'eth_chainId', [], { url, headers: url ? pm.headers : undefined }))
        .catch(() => {});
    }
  }

  /** JSON-RPC call over an identity's tunnel, failing over across RPC endpoints. */
  async rpc<T = any>(identity: string, method: string, params: unknown[] = [], opts: { url?: string; headers?: Record<string, string>; kind?: FlowKind; network?: NetworkConfig } = {}): Promise<T> {
    const net = opts.network ?? this.net;
    const urls = opts.url ? [opts.url] : rotateList(net.rpcUrls, net === this.net ? this.rpcIndex : 0);
    let lastErr: unknown;
    for (const url of urls) {
      try {
        const res = await this.pool.fetch(identity, url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...opts.headers },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        }, { kind: opts.kind });
        const text = await res.text();
        let json: any;
        try {
          json = JSON.parse(text);
        } catch {
          throw new Error(`HTTP ${res.status} from ${new URL(url).host}: ${text.slice(0, 120)}`);
        }
        if (json.error) throw new RpcError(json.error.message ?? JSON.stringify(json.error), json.error.code);
        return json.result as T;
      } catch (e) {
        if (e instanceof RpcError) throw e; // the node answered; do not retry elsewhere
        lastErr = e;
        if (net === this.net && !opts.url) this.rpcIndex = (this.rpcIndex + 1) % net.rpcUrls.length;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  private paymaster(): { url: string; headers: Record<string, string> } {
    const headers: Record<string, string> = { 'user-agent': this.userAgent };
    if (this.sponsor) {
      headers['x-megafuel-policy-uuid'] = this.sponsor.policyUuid;
      return { url: this.net.privatePaymasterUrl.replace('{apiKey}', this.sponsor.apiKey), headers };
    }
    return { url: this.net.paymasterUrl, headers };
  }

  async getBalance(address: string): Promise<bigint> {
    return BigInt(await this.rpc(IDENTITY.wallet(address), 'eth_getBalance', [address, 'latest']));
  }

  async blockNumber(identity: string = IDENTITY.public): Promise<number> {
    return Number(await this.rpc(identity, 'eth_blockNumber'));
  }

  /** BNB/USD over the public-data tunnel (not linked to any wallet). */
  async bnbPrice(): Promise<number | undefined> {
    const res = await this.pool.fetch(IDENTITY.public, PRICE_URL, { headers: { accept: 'application/json' } }, { kind: 'price' });
    if (!res.ok) return undefined;
    const j: any = await res.json();
    return j?.binancecoin?.usd;
  }

  /**
   * Resolve a .bnb name by reading the SPACE ID registry over RPC (through the
   * mixnet), instead of calling SPACE ID's HTTP API, which would see who asked.
   */
  async resolveName(name: string): Promise<Address | undefined> {
    const node = namehash(normalize(name));
    const mainnet = NETWORKS[SPACE_ID.rpcNetwork];
    const call = async (to: Address, data: Hex) =>
      this.rpc<Hex>(IDENTITY.public, 'eth_call', [{ to, data }, 'latest'], { network: mainnet, kind: 'name-lookup' });
    const resolverRaw = await call(SPACE_ID.registry, encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'resolver', args: [node] }));
    const resolver = decodeFunctionResult({ abi: REGISTRY_ABI, functionName: 'resolver', data: resolverRaw });
    if (/^0x0+$/.test(resolver)) return undefined;
    const addrRaw = await call(resolver, encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'addr', args: [node] }));
    const addr = decodeFunctionResult({ abi: RESOLVER_ABI, functionName: 'addr', data: addrRaw });
    return /^0x0+$/.test(addr) ? undefined : addr;
  }

  /**
   * Send a transfer with every hop routed through the mixnet.
   *
   *  wallet tunnel     -> nonce, gas estimate, sponsorship check
   *  broadcast tunnel  -> eth_sendRawTransaction (paymaster or RPC)
   *  observer tunnel   -> confirmation, polled at random intervals
   *
   * The tunnel that sends is never the tunnel that watches, and the watcher
   * starts after a random delay, so the RPC cannot match "who sent" to "who
   * waited for it" by exit IP or by a polling burst right after broadcast.
   */
  async transfer(req: TransferRequest): Promise<TransferResult> {
    const step = async <T>(name: StepName, identity: string | undefined, fn: () => Promise<T>, describe?: (v: T) => string): Promise<T> => {
      const t = Date.now();
      const emit = (e: StepEvent) => {
        req.onStep?.(e);
        this.emit('step', e);
      };
      emit({ step: name, status: 'running', identity });
      try {
        const v = await fn();
        emit({ step: name, status: 'done', ms: Date.now() - t, identity, detail: describe?.(v) });
        return v;
      } catch (e: any) {
        emit({ step: name, status: 'error', ms: Date.now() - t, identity, detail: String(e?.message ?? e) });
        throw e;
      }
    };
    const skip = (name: StepName, detail: string) => {
      const e: StepEvent = { step: name, status: 'skipped', detail };
      req.onStep?.(e);
      this.emit('step', e);
    };

    const account = privateKeyToAccount(req.privateKey);
    const walletId = IDENTITY.wallet(account.address);
    const pm = this.paymaster();

    let to: Address;
    if (/^0x[0-9a-fA-F]{40}$/.test(req.to)) {
      to = req.to as Address;
      skip('resolve-name', 'recipient is an address');
    } else {
      const resolved = await step('resolve-name', IDENTITY.public, () => this.resolveName(req.to), (a) => `${req.to} -> ${a}`);
      if (!resolved) throw new Error(`could not resolve ${req.to}`);
      to = resolved;
    }

    const wantSponsor = req.sponsored !== false;
    const data = req.data ?? '0x';

    const gas = await step('gas-estimate', walletId, async () => {
      const est = BigInt(await this.rpc(walletId, 'eth_estimateGas', [{ from: account.address, to, value: toHex(req.value), data }]));
      return (est * 12n) / 10n; // 20% headroom
    }, (g) => `gas limit ${g}`);

    let sponsored = false;
    if (wantSponsor) {
      sponsored = await step('sponsor-check', walletId, async () => {
        const r = await this.rpc<{ sponsorable: boolean; sponsorName?: string }>(walletId, 'pm_isSponsorable',
          [{ from: account.address, to, value: toHex(req.value), data, gas: toHex(gas) }], { url: pm.url, headers: pm.headers });
        return !!r?.sponsorable;
      }, (s) => (s ? 'MegaFuel will pay the gas' : 'no MegaFuel policy covers this; paying gas in ' + this.net.nativeSymbol));
    } else {
      skip('sponsor-check', 'sponsorship not requested');
    }

    const nonce = await step('nonce', walletId, async () => {
      // MegaFuel asks wallets to take the nonce from the paymaster for sponsored txs.
      const r = sponsored
        ? await this.rpc(walletId, 'eth_getTransactionCount', [account.address, 'pending'], { url: pm.url, headers: pm.headers })
        : await this.rpc(walletId, 'eth_getTransactionCount', [account.address, 'pending']);
      return Number(r);
    }, (n) => `nonce ${n}`);

    const gasPrice = sponsored ? 0n : BigInt(await step('gas-estimate', walletId, () => this.rpc(walletId, 'eth_gasPrice'), (p) => `gas price ${formatGwei(BigInt(p))} gwei`));

    const raw = await step('sign', undefined, () =>
      account.signTransaction({ type: 'legacy', chainId: this.net.chainId, nonce, gas, gasPrice, to, value: req.value, data }),
      () => 'signed locally (key never leaves this machine)');

    const hash = await step('broadcast', IDENTITY.broadcast, () =>
      sponsored
        ? this.rpc<Hex>(IDENTITY.broadcast, 'eth_sendRawTransaction', [raw], { url: pm.url, headers: pm.headers })
        : this.rpc<Hex>(IDENTITY.broadcast, 'eth_sendRawTransaction', [raw]),
      (h) => `tx ${h}`);

    const receipt = await step('confirm', IDENTITY.observer, () => this.waitForReceipt(hash), (r) =>
      r ? `${r.status === '0x1' ? 'confirmed' : 'reverted'} in block ${Number(r.blockNumber)}` : 'not confirmed yet (still pending)');

    return {
      hash,
      from: account.address,
      to,
      sponsored,
      status: receipt ? (receipt.status === '0x1' ? 'success' : 'reverted') : 'pending',
      blockNumber: receipt ? Number(receipt.blockNumber) : undefined,
      explorerUrl: `${this.net.explorer}/tx/${hash}`,
    };
  }

  /** Poll for a receipt from the observer tunnel, at random intervals, after a random start delay. */
  async waitForReceipt(hash: Hex, timeoutMs = 180_000): Promise<{ status: Hex; blockNumber: Hex } | null> {
    const end = Date.now() + timeoutMs;
    await sleep(jitter(1_500, 4_000));
    while (Date.now() < end) {
      try {
        const r = await this.rpc(IDENTITY.observer, 'eth_getTransactionReceipt', [hash]);
        if (r) return r;
      } catch (e) {
        if (e instanceof UmbraBlockedError) throw e;
      }
      await sleep(jitter(2_000, 5_000));
    }
    return null;
  }

  close() {
    if (this.ownsPool) this.pool.shutdown();
  }
}

export class RpcError extends Error {
  code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

const toHex = (v: bigint | number) => `0x${v.toString(16)}` as Hex;
function rotateList<T>(xs: T[], start: number): T[] {
  return xs.map((_, i) => xs[(start + i) % xs.length]);
}
