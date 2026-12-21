# Umbra

[![BNB Chain Privacy Hackathon · Nym track](https://img.shields.io/badge/BNB_Privacy_Hackathon-Nym_track-F0B90B)](#for-the-judges)
[![CI](https://github.com/Jfash-cmd/umbra/actions/workflows/ci.yml/badge.svg)](https://github.com/Jfash-cmd/umbra/actions/workflows/ci.yml)
[![Runs on BSC testnet](https://img.shields.io/badge/runs_on-BSC_testnet-1f2329)](#what-is-real-and-what-is-testnet)
[![113 requests through Nym](https://img.shields.io/badge/through_Nym-113_requests-2b2f36)](#measured-on-a-real-run)
[![Leak test 10/10](https://img.shields.io/badge/leak_test-10%2F10_blocked-2b2f36)](#measured-on-a-real-run)
[![0 direct connections](https://img.shields.io/badge/direct_connections-0-2b2f36)](#measured-on-a-real-run)

**Send crypto without revealing who you are.** **Your payment stays public. You don't.**

*Umbra* is Latin for shadow: the darkest part of an eclipse, where the light can't reach. It is a crypto wallet for BNB Chain that sends every one of its internet requests through the [Nym](https://nym.com) privacy network, so the companies your wallet talks to never learn that the wallet is yours.

Every wallet has to talk to companies to work: a blockchain server to check your balance and send payments, a fee sponsor, a price service, a name service. Each one sees your IP address, which points to your home internet connection, and can save it next to your wallet. Umbra closes that gap without changing how you use crypto.

It runs today on BNB Smart Chain testnet, through the live Nym network.

> **What it means for Alice.** Alice sends Bob 0.1 BNB. With a normal wallet, the company handling it notes her IP address and saves it next to her wallet: from then on, anyone who sees those records can tell the wallet is hers and see every payment she has made. With Umbra, the payment travels through five computers in the Nym network first. The company only sees a shared Nym computer used by thousands of people. The payment still goes through, but nothing links the wallet to Alice.

**[Website and demo](https://umbra-bnb.vercel.app)** · **[Video (1:18)](https://umbra-bnb.vercel.app/#watch)** · **[Run it](#check-it-yourself-in-5-minutes)** · **[How it works](#how-it-works)** · **[For the judges](#for-the-judges)** · **[Privacy report](#measured-on-a-real-run)**

| | |
|---|---|
| **What it is** | A private wallet for BNB Chain that runs on your computer |
| **What it hides** | Your IP address, from every company your wallet talks to |
| **What it doesn't hide** | The payment itself: amounts and wallets stay public on the blockchain |
| **Privacy network** | Nym mixnet, through [`@nymproject/mix-fetch`](https://www.npmjs.com/package/@nymproject/mix-fetch) |
| **Chain** | BNB Smart Chain testnet (chain ID 97) |
| **Free fees** | [MegaFuel](https://docs.nodereal.io/docs/megafuel-overview) paymaster, asked privately |
| **Other apps** | Any wallet or agent can use it at `http://127.0.0.1:7077/rpc/97` |

[![The Umbra app: what a company sees without Umbra (your real IP) and with Umbra (a shared Nym computer)](docs/images/hero.png)](docs/images/hero.png)

*The first screen compares, live, what a company sees without Umbra and with it. Your real IP never appears in these screenshots.*

## What only Umbra does

- **It hides every step of a payment, not just the last one.** Before a payment reaches the chain, a wallet makes up to six requests: name lookup, fee estimate, sponsorship check, nonce, broadcast and confirmation polling. Umbra sends all six through Nym (6 of 6). The seventh step, signing, never leaves your computer.
- **It splits your activity across four separate routes.** Checking, sending, watching and public lookups each use their own Nym connection and exit IP address, so no company can tell that the computer that checked your balance is the one that sent the payment (4 routes, 4 different exit IPs).
- **It cannot leak by accident.** The Umbra program is not allowed to open a direct connection at all. Every Node.js way to connect or look up an address is replaced with one that refuses (10 of 10 blocked). A library that tries to connect on its own fails loudly instead of leaking.
- **It never falls back to the open internet.** When a Nym route is slow or blocked, Umbra swaps it for a fresh one and tries again. If every try fails, it stops with an error (26 route swaps in one session, 0 direct retries).
- **It proves all of this from real traffic.** One click writes a privacy report: every request, where it went, whether it used Nym, an IP check, the leak test and an operating-system check of the program's open connections.
- **It protects other apps too.** Point MetaMask, a script or an AI agent at Umbra's local RPC address and its traffic gets the same protection.

## Measured on a real run

From the privacy report generated on **20 December 2026** on BSC testnet, through the live Nym network ([`src/report.ts`](src/report.ts) builds it; run `npm run bench` to make your own).

| What | Measured |
|---|---|
| Requests sent through Nym | **113**, across 4 kinds of traffic |
| Requests sent directly | **0** (the only exception is Nym's own setup, which carries no wallet data) |
| Leak test | **10 of 10** direct-connection methods refused |
| Direct connections held by the Umbra program | **0** (checked with `Get-NetTCPConnection` on Windows) |
| Exit IP addresses seen by companies | **4 different ones**, none of them the user's |
| Route swaps after a slow or failed route | **26**, all retried through Nym |
| Balance check, median time | **1.08 s** through Nym (slowest 5%: 33 s) |
| Price lookup, median time | **932 ms** through Nym (slowest 5%: 8.5 s) |
| Another app via the RPC address, median time | **1.14 s** through Nym |

Private requests take about a second instead of a fraction of one. On a bad day for the Nym network, some take much longer and get retried on a new route. The report says so openly.

## Every Nym and BNB feature it uses

| Feature | What it does in Umbra | Where in the code |
|---|---|---|
| Nym `setupMixTunnel` + `mixFetch` | Opens a private tunnel and sends every request through the mixnet | [`src/tunnel-worker.ts`](src/tunnel-worker.ts) |
| One Nym client per route | Separate exit IPs for wallet, sending, watching and public info | [`src/pool.ts`](src/pool.ts), [`src/config.ts`](src/config.ts) |
| Route swap on failure | Replaces a slow or dead tunnel with a fresh one, never goes direct | [`src/pool.ts`](src/pool.ts) (`rotate`) |
| Connection guard | Replaces `fetch`, `WebSocket`, `net`, `tls`, `http(s)`, `dns`, `dgram` with refusals | [`src/guard.ts`](src/guard.ts) |
| BSC JSON-RPC | Balance, fee estimate, nonce, broadcast, confirmation | [`src/umbra.ts`](src/umbra.ts) |
| MegaFuel `pm_isSponsorable` | Asks privately whether the fee can be paid for you | [`src/umbra.ts`](src/umbra.ts) |
| MegaFuel paymaster broadcast | Sends sponsored payments through the paymaster | [`src/umbra.ts`](src/umbra.ts) |
| SPACE ID `.bnb` names | Reads the registry over RPC through Nym, not SPACE ID's own web API | [`src/umbra.ts`](src/umbra.ts) (`resolveName`) |
| viem transport | Lets any viem app send its RPC through Umbra | [`src/index.ts`](src/index.ts) (`umbraTransport`) |
| Local RPC proxy | Gives MetaMask, scripts and agents the same protection | [`src/daemon.ts`](src/daemon.ts) |
| Flow ledger + report | Records every request and writes the privacy report | [`src/ledger.ts`](src/ledger.ts), [`src/report.ts`](src/report.ts) |

## Check it yourself in 5 minutes

1. **Install and start:** `npm install`, then `npm start`. Open `http://127.0.0.1:7077`. You need Node.js 23.6 or newer.
2. **Wait for the routes:** the top bar shows `4 ROUTES READY` after a minute or two.
3. **See what companies see:** click **Check what companies see**. Your real IP appears only on the direct comparison check. Each route shows a different Nym IP address.
4. **Run the leak test:** in the Proof section it should say `10/10 blocked`.
5. **Protect another app:** run `curl -X POST http://127.0.0.1:7077/rpc/97 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}'`. The request appears in the activity table as private.
6. **Create the report:** click **Create report**, or run `npm run bench -- 5`. It is saved to `reports/routing-report.md`.

## For the judges

| Judged on | Where to see it |
|---|---|
| **Network-flow coverage (30%)** | Every step of a payment goes through Nym: [every network step](#every-network-step), [`src/umbra.ts`](src/umbra.ts), the activity table in the app |
| **Routing report (25%)** | Written from real traffic: coverage, IP check, bypass detection, socket audit, latency of 3+ flows. [`src/report.ts`](src/report.ts), **Create report** button, `npm run bench` |
| **End-to-end on BNB (25%)** | Balance, `.bnb` lookup, fee estimate, MegaFuel check, broadcast and confirmation on BSC testnet: [`src/umbra.ts`](src/umbra.ts) (`transfer`) |
| **Use of the BNB stack (20%)** | BSC JSON-RPC, MegaFuel paymaster, SPACE ID `.bnb` names, viem: [the feature table](#every-nym-and-bnb-feature-it-uses) |

## Status

| Part | Status |
|---|---|
| Private balance and price checks through Nym | ✅ Working on testnet |
| Four separate routes with their own exit IPs | ✅ Working |
| Leak guard (10 of 10 methods blocked) | ✅ Working, unit-tested |
| Route swap, never direct | ✅ Working, unit-tested |
| `.bnb` name lookups through Nym | ✅ Working |
| Local RPC address for other apps | ✅ Working |
| Privacy report from real traffic | ✅ Working |
| Private payment with all seven steps | ✅ Working on testnet: [see the payment](https://testnet.bscscan.com/tx/0x33a7c2fd1e9f26fbc1ffe88557f4c80f35b4cf30b52e318bb9df3d22664e0037) |
| Gas-free payments with MegaFuel | ✅ Built; needs a MegaFuel policy that covers the payment |

## The problem

1. **Payments are public, so privacy rests on the wallet not being linked to you.** The weak link is the internet connection, not the blockchain.
2. **Every wallet request carries your IP address.** Blockchain servers, fee sponsors, price services and name services all see it, and many keep logs.
3. **One payment makes several requests.** Each request leaks a different piece: who you are paying, what you are about to do, when you are waiting for it.
4. **Privacy tools usually skip this layer.** Mixers and shielded pools hide the payment on the chain, but the requests around it still come from your home connection.

## What Umbra does

| Feature | What you do | What happens underneath |
|---|---|---|
| Private balance | Open the app | Balance and price requests go through Nym on separate routes |
| Private payment | Type an address or `.bnb` name, an amount, press send | Seven steps: signing stays on your computer, the other six go through Nym across three routes, with random timing on confirmation checks |
| Free fees | Leave "Let MegaFuel pay the fee" on | MegaFuel is asked privately; if a policy covers it, it pays the fee |
| Leak test | Click **Run the test again** | Ten ways of connecting directly are tried, and all must be refused |
| Privacy report | Click **Create report** | A full record of every request is written to `reports/` |
| Other apps | Add the RPC address to MetaMask or an agent | Their requests get the same Nym routing and guard |

[![How it works: a direct line to the server, versus five computers in the Nym network](docs/images/how.png)](docs/images/how.png)

*Without Umbra, one direct line. With Umbra, five computers in between: entry, three mixes and exit.*

[![The send screen after a real payment: each question and answer travels through Nym](docs/images/send.png)](docs/images/send.png)

*The send screen shows each step as it happens. This is [a real payment on BSC testnet](https://testnet.bscscan.com/tx/0x33a7c2fd1e9f26fbc1ffe88557f4c80f35b4cf30b52e318bb9df3d22664e0037). It took about two and a half minutes, because Umbra had to try again on new Nym routes.*

[![Four private routes, each with its own IP address](docs/images/routes.png)](docs/images/routes.png)

*Each route shows companies a different IP address. Yours stays hidden.*

[![Proof: leak test, privacy report and the RPC address for other apps](docs/images/proof.png)](docs/images/proof.png)

*Three ways to check: the leak test, the privacy report, and protection for other apps.*

## What is real, and what is testnet

| Part | Today | On mainnet |
|---|---|---|
| Nym network | The real, live Nym mixnet | Same |
| Chain | BNB Smart Chain testnet (97) | BNB Smart Chain (56), already configured |
| Wallet | A throwaway test key in `.umbra/wallet.json` | Bring your own wallet through the RPC address |
| MegaFuel | Public testnet policies | Your own policy and API key |
| `.bnb` names | Read from the mainnet SPACE ID registry | Same |

## Where trust sits

- **Your Nym entry computer** sees your IP address, but only encrypted packets of the same size. It doesn't learn where they go.
- **Nym exit computers** see where a request is going, but the contents stay encrypted.
- **Blockchain servers, MegaFuel and price services** see the request, but only from a shared Nym exit.
- **MegaFuel private policies and API keys** identify their owner, whatever the IP address. Umbra lists this in the report.
- **Your private key** never leaves your computer. Payments are signed locally.

## How it works

```mermaid
flowchart LR
  UI[Umbra app<br/>in your browser] -->|loopback only| RT[Umbra program<br/>no internet access]
  RT -->|wallet| W[Nym tunnel 1]
  RT -->|sending| S[Nym tunnel 2]
  RT -->|watching| O[Nym tunnel 3]
  RT -->|public info| P[Nym tunnel 4]
  W --> MIX((Nym mixnet<br/>5 hops))
  S --> MIX
  O --> MIX
  P --> MIX
  MIX --> RPC[BSC RPC]
  MIX --> MF[MegaFuel]
  MIX --> CG[Price service]
```

1. **The guard.** The Umbra program starts by replacing every way it could connect to the internet. From then on it can only talk to your browser on your own computer and to its tunnel processes.
2. **The tunnels.** Each route runs in its own child process with its own Nym client. Nym's tunnel is one per process and can't restart after it fails, so separate processes are what make separate exit IPs and route swaps possible.
3. **The ledger.** Every request is recorded with its route, destination and time. The app's activity table and the privacy report are both built from it.

### Every network step

| Step | What it reveals without Umbra | How Umbra sends it |
|---|---|---|
| `.bnb` name lookup | who you are paying | SPACE ID registry over RPC, public-info route |
| Fee estimate | the exact call you are about to make | wallet route |
| MegaFuel `pm_isSponsorable` | sender, recipient and data, before you sign | wallet route |
| Nonce | that this address is about to send | wallet route |
| Broadcast | that this client sent the transaction | **separate** sending route |
| Confirmation polling | interest in this transaction, and timing | **separate** watching route, random delay and intervals |
| Balance | which addresses you own | wallet route |
| BNB/USD price | that a wallet is open, and when | public-info route |

## Run it yourself

```bash
npm install
npm start             # the Umbra app at http://127.0.0.1:7077
npm run selftest      # leak test + one request per route + privacy report
npm run bench -- 5    # measure every kind of request and write the report
npm test              # unit tests
```

- The first start creates a **testnet-only** wallet in `.umbra/wallet.json`. It holds a private key in plain text and is excluded from git. Never put real money in it.
- Test BNB: the [QuickNode faucet](https://faucet.quicknode.com/bnb/testnet) needs no real BNB. The [BNB Chain faucet](https://www.bnbchain.org/en/testnet-faucet) gives more, but the receiving wallet must hold 0.002 real BNB.
- Your own MegaFuel policy: create an API key at [nodereal.io/meganode](https://nodereal.io/meganode), make a BSC testnet policy, then start with `UMBRA_MEGAFUEL_API_KEY=... UMBRA_MEGAFUEL_POLICY_UUID=... npm start`.
- Use it from code: `import { Umbra, installGuard, umbraTransport } from 'umbra-bnb'`.

## Layout

```
bin/umbra.ts           command line: daemon, selftest, bench, report
src/umbra.ts           balance, .bnb lookup, private transfer (all seven steps)
src/pool.ts            one Nym tunnel per route, route swaps, never direct
src/tunnel-worker.ts   child process that runs Nym's mix-fetch tunnel
src/guard.ts           blocks every direct connection in the main program
src/daemon.ts          local web server, live events, RPC proxy
src/ledger.ts          records every request
src/report.ts          writes the privacy report, socket audit
src/config.ts          networks, MegaFuel, SPACE ID, routes
ui/                    the Umbra app (HTML, CSS, JS, bundled fonts)
test/                  unit tests
docs/images/           screenshots for this README
site/                  the public demo website: a replay of one real payment (`node site/build.mjs`)
```

## Limits

- Payments are public once they're on the blockchain. Umbra hides who sent them over the internet, not what they contain.
- Nym's encrypted connections can be told apart from a normal browser's.
- When few people use a Nym exit at the same moment, long-running patterns are easier to match up.
- Private requests take seconds, not milliseconds.

Sources: [Nym docs](https://nym.com/docs), [mix-fetch](https://www.npmjs.com/package/@nymproject/mix-fetch), [MegaFuel](https://docs.nodereal.io/docs/megafuel-overview), [SPACE ID](https://docs.space.id), [BNB Chain testnet faucet](https://www.bnbchain.org/en/testnet-faucet).

## License

Apache-2.0, see [LICENSE](LICENSE). The bundled Geist and Instrument Serif fonts use the SIL Open Font License; see [ui/fonts](ui/fonts).
