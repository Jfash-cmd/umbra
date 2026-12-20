# Umbra

**Send crypto without revealing who you are.**

Umbra is a crypto wallet for BNB Chain that keeps your identity private. It sends all of its internet traffic through the [Nym](https://nym.com) privacy network, so the companies your wallet talks to never learn that the wallet is yours.

Built for the BNB Chain Privacy Hackathon, Nym track.

## What is Umbra, in plain words?

**The problem.** Payments on a blockchain are public, but they are linked to a wallet, not to a person. The weak spot is the internet connection. To work, every wallet talks to several companies: a blockchain server to check your balance and send payments, a fee sponsor, a price service, a name service. Each one sees your **IP address**, which points to your home internet connection, and can save it next to your wallet. After that, the wallet is no longer anonymous.

**What Umbra does.** Before anything leaves your computer, Umbra passes it through five computers in the Nym network, run by different people around the world. The company at the other end only sees the last one, a computer shared by thousands of Nym users. It can't tell which of them you are.

**What it doesn't hide.** The payment itself. The amount, and which wallet paid which, are always public on the blockchain. Umbra hides the person behind the wallet, not the payment.

### A simple example: Alice sends Bob 0.1 BNB

| With a normal wallet | With Umbra |
|---|---|
| Alice presses send. | Alice presses send. |
| The company handling it notes her IP address, which points to her home. | Umbra passes the payment through five computers in the Nym network first. |
| It saves that next to her wallet. | The company only sees a shared Nym computer, used by thousands of people at once. |
| ✕ Anyone who sees those records can tell the wallet is Alice's, and see every payment she has ever made. | ✓ The payment still goes through, but nothing links the wallet to Alice. |

## What you can do with it

The Umbra app runs on your own computer at `http://127.0.0.1:7077`.

- **See the difference live.** The first screen shows the IP address a company sees without Umbra (yours) next to the one it sees with Umbra (a shared Nym computer).
- **Check your balance privately**, with the BNB price in dollars.
- **Send a payment** and watch each of its seven steps go through Nym: look up a `.bnb` name, work out the fee, ask MegaFuel to pay the fee, prepare, sign, send, and check it went through.
- **Four separate private routes.** Checking, sending, watching for confirmation and public lookups each use their own path and their own IP address, so no company can piece your activity together.
- **Watch every connection.** The activity table lists everything that leaves your computer: where it went, whether it was private, and how long it took. When a route is slow, Umbra swaps it for a fresh one and says so.
- **Prove it.** A one-click leak test, a privacy report built from your real traffic, and a "check what companies see" button.
- **Protect other apps.** Point MetaMask, a script or an AI agent at `http://127.0.0.1:7077/rpc/97` and its traffic gets the same protection.

## Three promises

1. **It never connects directly.** The Umbra program is not allowed to reach the internet on its own. Every way a Node.js program can open a connection or look up an address (`fetch`, `WebSocket`, `net`, `tls`, `http(s)`, `dns`, `dgram`) is replaced with one that refuses. Traffic can only leave through Nym. If a library tries to connect by itself, it fails loudly instead of leaking your IP address.
2. **Your steps can't be linked.** Each route (wallet, sending, watching, public info) has its own Nym connection and its own exit IP address. The blockchain server can't tell that the computer that checked your balance is the one that sent the payment, or the one waiting for it to go through.
3. **It never falls back.** All Nym users share a small set of exit computers, so public servers sometimes slow them down or block them. The easy "fix", retrying without Nym, would leak. Umbra instead swaps in a fresh route with a new IP address and tries again. If every try fails, it stops with an error. It never sends anything directly.

## Run it

You need **Node.js 23.6 or newer**. Umbra runs TypeScript directly, so there is no build step.

```bash
npm install
npm start             # opens the Umbra app at http://127.0.0.1:7077
npm run selftest      # leak test + one request per route + privacy report
npm run bench -- 5    # measure every kind of request, private vs direct, and write the report
npm test              # unit tests
```

The first start can take a minute or two while Umbra connects its four Nym routes. The top bar shows `4 ROUTES READY` when it's done.

On first run Umbra creates a **testnet-only** demo wallet in `.umbra/wallet.json`. That file holds a private key in plain text and is excluded from git. Never put real money in it.

### Getting test BNB

You only need test BNB to send a payment. Everything else works with an empty wallet.

- [QuickNode faucet](https://faucet.quicknode.com/bnb/testnet): no real BNB needed, may ask you to sign in.
- [BNB Chain faucet](https://www.bnbchain.org/en/testnet-faucet): 0.3 tBNB a day, but the receiving wallet must hold at least 0.002 real BNB on the main network.

### Free fees with MegaFuel

[MegaFuel](https://docs.nodereal.io/docs/megafuel-overview) can pay the network fee for you, but only for payments one of its policies covers. Without your own policy, Umbra still asks (privately) and otherwise pays the fee in tBNB. To sponsor your own payments:

1. Sign in at [nodereal.io/meganode](https://nodereal.io/meganode) and create an API key.
2. In the MegaFuel dashboard, create a BSC Testnet policy and fund it with tBNB.
3. Start Umbra with:

```bash
UMBRA_MEGAFUEL_API_KEY=... UMBRA_MEGAFUEL_POLICY_UUID=... npm start
```

A private policy identifies its owner to NodeReal, whatever the IP address. The report lists this under limits.

## The privacy report

Every request is recorded. The **Create report** button (or `npm run bench`) turns that record into `reports/routing-report.md`:

1. **Coverage:** every kind of request, where it went, whether it used Nym, and why each exception exists.
2. **IP check:** your real IP address next to the exit IP address of each route.
3. **Leak detection:** the leak test, process isolation, and an operating-system check of every Umbra process's connections.
4. **Speed:** median and slowest times per kind of request, private vs direct.
5. **Limits:** what Umbra does not hide.

## For developers

### Every network step

| Step | What it reveals without Umbra | How Umbra sends it |
|---|---|---|
| `.bnb` name lookup | who you are paying | SPACE ID registry read over RPC, through Nym (not SPACE ID's HTTP API) |
| Fee estimate | the exact call you are about to make | Nym, wallet route |
| MegaFuel `pm_isSponsorable` | sender, recipient and data, before you sign | Nym, wallet route |
| Nonce | that this address is about to send | Nym, wallet route |
| Broadcast | that this client sent the transaction | Nym, **separate** sending route |
| Confirmation polling | interest in this transaction, and timing | Nym, **separate** watching route, random start delay and intervals |
| Balance | which addresses you own | Nym, wallet route |
| BNB/USD price | that a wallet is open, and when | Nym, public-info route |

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

### How it fits together

```
 browser UI ──loopback──▶ Umbra runtime (no network access: guard)
                              │ IPC
          ┌──────────┬────────┼─────────┬──────────┐
          ▼          ▼        ▼         ▼          ▼
     wallet route  sending  watching  public     spare     ← one process + one Nym client each
          │          │        │         │
          └──────────┴── Nym mixnet (5 hops, Sphinx packets, cover traffic) ──▶ exits ──▶ RPC / MegaFuel / CoinGecko
```

Nym's tunnel (`@nymproject/mix-fetch`) is one per process and cannot restart once it has failed, so Umbra runs each route in its own child process. That is what makes separate exit IP addresses and route swapping possible.

## Limits

- Payments are public once they're on the blockchain. Umbra hides who sent them over the internet, not what they contain.
- Your Nym entry computer sees your IP address, but only encrypted packets. Exit computers see where a request is going, but its contents stay encrypted.
- Nym's encrypted connections can be told apart from a normal browser's.
- API keys and private MegaFuel policies identify their owner.
- Private requests take seconds, not milliseconds. See the speed table in the report.

## License

Apache-2.0. See [LICENSE](LICENSE). The bundled Geist and Instrument Serif fonts are under the SIL Open Font License; their licences are in [ui/fonts](ui/fonts).
