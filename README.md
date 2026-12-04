# VtxoEVM

Deploying agents on EVM using VTXO.

A Lightning payment authorizes an agent. Tachi deploys that agent's mandate on Bitcoin Signet and pays the deploy gas from virtual outputs. The same payment fixes the swap the agent may later request through the Uniswap Trade API. On Base Sepolia, a Bloxchain account will only forward that swap through `SwapGate`.

## Flow

1. `POST /v1/agents` returns HTTP 402 with a macaroon and an invoice. The macaroon caveats are the init-code hash, the sat cap, the action hash, and the invoice amount.
2. The wallet pays the invoice. Arkade `pay` does this when the invoice is a real BOLT11. The local demo wallet does it when no Lightning node is configured.
3. `POST /v1/agents/redeem` with `Authorization: L402 <macaroon>:<preimage>` checks the signature and `sha256(preimage)`.
4. With `TACHI_PRIVATE_KEY` set, the server deploys `AgentMandate` on Signet. The SDK spends Tachi virtual outputs for gas. Without the key, the payment is recorded as authorized and the init code is ready to deploy.
5. A spend at or under the sat cap is allowed. A spend over the cap reverts with `OverCap`.
6. A swap at or under `maxAmount` can be quoted from the Trade API. A larger amount is rejected before the request is sent, and `SwapGate` reverts with `OverMax` if it is called anyway.

## What runs where

The agent checks the macaroon, the preimage, the sat cap, and the swap max on its own.

Tachi is the place the mandate is deployed. Gas comes from the sender's virtual outputs. The contract address and transaction hash are on the redeem response once a funded key is set. Explorer: [signet.tachibtcscan.com](https://signet.tachibtcscan.com).

The local stand-in is the memory invoice, used when `LND_REST_URL` is unset. It is not a BOLT11 invoice, so Arkade cannot pay it. Set `LND_REST_URL` and `LND_MACAROON` and the 402 response carries a real invoice. Arkade pays that invoice with `payWithArkade` in `src/arkade/pay.ts`.

The person broadcasts the Bloxchain file. The agent signs as the requester role `LIGHTNING_AGENT` and does not hold Owner, Broadcaster, or Recovery.

## Run

```bash
forge test
npm test
npm run demo
```

The demo prints one allowed spend, one over-cap rejection, one allowed swap, and one over-max rejection.

```bash
cp .env.example .env
# set VTXOEVM_DEMO=1 for the local pay button
npm start
```

Open http://127.0.0.1:8787.

| Variable | Use |
|---|---|
| `TACHI_PRIVATE_KEY` | 32-byte hex key with Signet virtual outputs. Redeem then deploys. |
| `TACHI_RPC` | Defaults to `https://rpc-signet.tachibtc.com`. |
| `LND_REST_URL`, `LND_MACAROON` | Invoice source. Arkade pays the BOLT11. |
| `UNISWAP_API_KEY` | Trade API key. Stays on the server. |
| `SWAPPER` | Address the quote names as `swapper`. Use the `SwapGate` once it is deployed. |
| `VTXOEVM_DEMO` | `1` turns on the local pay button. Leave it unset when an LND node is issuing invoices. |

Faucet for Signet coins: [faucet.tachibtc.com/signet](https://faucet.tachibtc.com/signet).

## Contracts

`contracts/AgentMandate.sol` is the Signet mandate. `spend` records a payment inside the cap and reverts above it. SatVM contracts do not hold native bitcoin, so the cap is accounting. The virtual outputs pay gas on the deploy transaction in `src/tachi/deploy.ts`.

`contracts/SwapGate.sol` is the Base Sepolia action. `execute` reverts above `maxAmount`, checks that the calldata is Universal Router `execute` (`0x3593564c`), approves Permit2 for that exact amount, and forwards the call. The Trade API chain is Base Sepolia (`84532`), router `0x8702463e73f74d0b6765aBceb314Ef07aCb92650`.

The action hash is `keccak256(abi.encode(router, tokenIn, tokenOut, maxAmount, capSats))`. The same hash is a macaroon caveat, an `AgentMandate` field, and a `SwapGate` field.

## Uniswap

`src/uniswap/quote.ts` calls `POST /v1/quote`, then `POST /v1/swap` when the route is `CLASSIC`, `WRAP`, `UNWRAP`, or `BRIDGE` and the quote does not ask for Permit2. The request sends:

```json
{"decision_origin":"autonomous","integration_name":"vtxoevm","version":"0.1.0"}
```

in `X-Agent-Info`, and `x-universal-router-version: 2.1.2`. When the quote includes `permitData`, the swapper signs it. That signature is not minted here.

Feedback form: https://developers.uniswap.org/hackathon-feedback

## Bloxchain

`src/bloxchain/file.ts` writes `bloxchain/portable-signed-meta-tx` version 1. Numbers in the payload are decimal strings. Import it at Approvals → Import signed file, check the decoded amount and the router, then execute with a Broadcaster. The file is a bearer instrument until its deadline.

Deploy one governed account on Base Sepolia from the official factory. Give the agent a custom requester role on `SwapGate.execute` only. Allowlist `SwapGate`. Leave Approval and Execute with a person.

The agent key is an Ethereum address because that is what the account recovers. The Lightning payment is bound by the action hash inside the macaroon and the two contracts.

Feedback form: https://forms.gle/DKkTisEkeEeh7nay7

## Security

The Tachi key and the Uniswap API key stay in the environment. The page never receives them. The demo payer can reveal a preimage only when `VTXOEVM_DEMO=1` and the invoice was created in memory.

`AgentMandate` will not record a spend above the remaining cap, and it will not record the same reference twice. `SwapGate` will not approve Permit2 for more than the requested amount, and that amount cannot exceed `maxAmount`. The gate checks the router selector and does not decode the inner Universal Router commands. The Permit2 allowance is the bound on what the router can pull from the gate.

A memory invoice is a local payment hash. A Signet deploy needs a funded virtual output. Restarting the process drops unpaid challenges, because the macaroon root is generated at boot unless you keep the process up. The Bloxchain file still has to be broadcast by a person.
