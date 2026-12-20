# Umbra

**Everyone hides the transaction. Umbra hides the conversations before it.**

A gas-free (MegaFuel-sponsored) transaction on BNB Chain talks to several servers before it ever reaches a block: a gas estimate, the MegaFuel sponsorship check, a nonce lookup, the broadcast, and then confirmation polling. Each of those servers sees your IP address next to your wallet and what you are about to do. Onchain privacy tools don't touch this layer.

Umbra routes **every hop** through the [Nym mixnet](https://nym.com), splits the hops across separate Nym identities so no single server can stitch them together, and makes it impossible for the app to leak by accident.

Built for the BNB Chain Privacy Hackathon, Nym track.

## What it does

| Hop | What it reveals in the clear | Umbra |
|---|---|---|
| `.bnb` name lookup | who you are paying | SPACE ID registry read over RPC, via the mixnet (not SPACE ID's HTTP API) |
| Gas estimate | the exact call you are about to make | mixnet, wallet identity |
| MegaFuel `pm_isSponsorable` | sender, recipient, call data, before you sign | mixnet, wallet identity |
| Nonce | that this address is about to send | mixnet, wallet identity |
| Broadcast | that this client sent this transaction | mixnet, **separate** broadcast identity |
| Confirmation polling | interest in this tx, and timing | mixnet, **separate** observer identity, random start delay and intervals |
| Balance | which addresses you own | mixnet, wallet identity |
| BNB/USD price | that a wallet is open, and when | mixnet, public-data identity |

### Three guarantees

1. **Fail-closed.** The Umbra runtime process cannot reach the internet. Every Node API that opens a connection or does a DNS lookup (`fetch`, `WebSocket`, `net`, `tls`, `http(s)`, `dns`, `dgram`) is replaced with one that refuses. Traffic leaves only through tunnel worker processes that run Nym's tunnel code. A library that calls `fetch()` directly fails loudly instead of leaking your IP.
2. **Unlinkable hops.** Each identity (wallet, broadcaster, observer, public data) has its own Nym client and exit IP. The RPC can't tell that the client that checked your balance is the one that broadcast the transaction, or the one waiting for its receipt.
3. **Throttle-safe.** All Nym users share a small set of exit IPs, so public endpoints sometimes rate-limit them. The natural "fix" — retrying without the mixnet — leaks. Umbra replaces the throttled tunnel with a fresh one (new exit) and retries there. After the last attempt it raises `UmbraBlockedError`. It never falls back to clearnet.

### The routing report writes itself

Every request is recorded in a flow ledger. `umbra bench` (or the **Generate routing report** button) turns it into `reports/routing-report.md`:

1. Network-flow coverage: every flow, its destination, mixnet vs. clearnet, and why each clearnet exception exists.
2. IP check: your real IP vs. the exit IP of each identity.
3. Bypass detection: the guard self-test, process isolation, and an OS-level socket audit of every Umbra process.
4. Latency: median and p95 per flow, mixnet vs. direct.
5. Limits: what Umbra does not hide.

## Run it

Requires Node.js 23.6+ (runs TypeScript directly, no build step).

```bash
npm install
npm start             # Umbra Wallet at http://127.0.0.1:7077
npm run selftest      # guard self-test + one request per identity + report
npm run bench -- 5    # measure every flow, mixnet vs direct, write the routing report
npm test              # unit tests (fail-closed rotation, guard, classifier, report)
```

The daemon creates a **testnet-only** demo wallet in `.umbra/wallet.json`. Fund it from the [BNB Chain testnet faucet](https://www.bnbchain.org/en/testnet-faucet).

### Gas-free transfers

MegaFuel only sponsors transactions that a policy covers. Without one, Umbra still asks (privately), then pays gas in tBNB. To sponsor your own transfers:

1. Sign in at [nodereal.io/meganode](https://nodereal.io/meganode) and create an API key.
2. At the MegaFuel dashboard, create a BSC Testnet policy and fund it with tBNB.
3. Start Umbra with:

```bash
UMBRA_MEGAFUEL_API_KEY=... UMBRA_MEGAFUEL_POLICY_UUID=... npm start
```

Note that a private policy identifies its owner to NodeReal whatever the IP; the report lists this under limits.

### Use Umbra from any wallet or agent

The daemon exposes a local JSON-RPC proxy. Point MetaMask, a script, or an AI agent at `http://127.0.0.1:7077/rpc/97` and every request goes through the mixnet with the same guarantees.

### Use the SDK

```ts
import { Umbra, installGuard } from 'umbra-bnb';

installGuard(); // optional: make this whole process unable to leak
const umbra = new Umbra({ network: 'bsc-testnet' });
umbra.warm(myAddress);

const tx = await umbra.transfer({
  privateKey,
  to: 'alice.bnb',
  value: 10n ** 15n,
  sponsored: true,
  onStep: (s) => console.log(s.step, s.status, s.detail),
});
```

With viem:

```ts
import { createPublicClient } from 'viem';
import { bscTestnet } from 'viem/chains';
import { Pool, umbraTransport } from 'umbra-bnb';

const pool = new Pool();
const client = createPublicClient({ chain: bscTestnet, transport: umbraTransport(pool, 'https://bsc-testnet-rpc.publicnode.com', 'my-agent') });
```

## How it works

```
 browser UI ──loopback──▶ Umbra runtime (no network access: guard)
                              │ IPC
          ┌──────────┬────────┼─────────┬──────────┐
          ▼          ▼        ▼         ▼          ▼
     wallet tunnel  broadcast observer  public    spare     ← one process + one Nym client each
          │          │        │         │
          └──────────┴── Nym mixnet (5 hops, Sphinx packets, cover traffic) ──▶ exits ──▶ RPC / MegaFuel / CoinGecko
```

Nym's tunnel is a per-process singleton that cannot restart once it has failed, so Umbra runs one tunnel per child process. That is what makes per-identity exits and exit rotation possible.

## Limits

- Transactions are public once included. Umbra hides who sent them over the network, not what they contain.
- Your Nym entry gateway sees your IP (but only encrypted packets). Exits see destinations and TLS ciphertext.
- Nym's TLS stack can be told apart from a browser's.
- API keys and private MegaFuel policies identify their owner.
- Mixnet requests take seconds, not milliseconds (see the latency table in the report).

## License

Apache-2.0
