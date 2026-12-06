# VtxoEVM

Deploying agents on EVM using VTXO.

A Lightning payment authorizes an agent. Tachi deploys that agent's mandate on Bitcoin Signet and pays the deploy gas from virtual outputs. The same payment fixes the swap the agent may later request through the Uniswap Trade API. On Base Sepolia, a Bloxchain account will only forward that swap through `SwapGate`.

## Flow

1. `POST /v1/agents` returns HTTP 402 with a macaroon and an L402 invoice. The macaroon caveats are the init-code hash, the sat cap, the action hash, and the invoice amount.
2. Arkade pays the L402 invoice. The preimage comes back with the payment.
3. `POST /v1/agents/redeem` with `Authorization: L402 <macaroon>:<preimage>` checks the signature and `sha256(preimage)`.
4. With `TACHI_PRIVATE_KEY` set, the server deploys `AgentMandate` on Signet. The SDK spends Tachi virtual outputs for gas. Without the key, the payment is recorded as authorized and the init code is ready to deploy.
5. A spend at or under the sat cap is allowed. A spend over the cap reverts with `OverCap`.
6. A swap at or under `maxAmount` can be quoted from the Trade API. A larger amount is rejected before the request is sent, and `SwapGate` reverts with `OverMax` if it is called anyway.

```mermaid
sequenceDiagram
  actor Person
  participant App as VtxoEVM
  participant Arkade
  participant Tachi as Tachi Signet
  participant Uni as Uniswap Trade API
  participant Gate as SwapGate

  Person->>App: POST /v1/agents
  App-->>Person: 402, macaroon, L402 invoice
  Person->>Arkade: Pay the L402 invoice
  Arkade-->>App: Preimage
  App->>App: Check the macaroon and the preimage
  App->>Tachi: Deploy AgentMandate, gas from virtual outputs
  Tachi-->>App: Contract address and transaction
  Person->>App: Spend inside the sat cap
  App->>Tachi: spend
  Tachi-->>App: Remaining cap
  Person->>App: Spend over the cap
  Tachi-->>App: OverCap
  Person->>App: Swap inside maxAmount
  App->>Uni: POST /quote, then POST /swap
  Uni-->>App: Universal Router calldata
  Person->>Gate: Broadcast the Bloxchain file
  Gate-->>Person: Settled, or OverMax
```

## Transactions

| Where | What | Link |
|---|---|---|
| Arkade | Lightning deposit into the wallet | [88a88d2e…](https://explorer.arkade.sh/tx/88a88d2ebd93b192b4f357b5e4471104d60f06dd99e8e53f25f5cb3f06737b14) |
| Arkade | Payment from the wallet before the Signet deploy | [ca430275…](https://explorer.arkade.sh/tx/ca430275c1ec2300044a224e719a8cedf8f986e390387b1323f613baccd6773f) |
| Arkade | Wallet | [ark1qzp…yptm96jsllj](https://explorer.arkade.sh/address/ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamecnm44l2cveq8cnducupcu9jpuaq54h7vxayjwynydm8ywg9yptm96jsllj) |
| Tachi | `AgentMandate` deploy on Signet | [b74adfd4…](https://signet.tachibtcscan.com/tx/b74adfd45ce25c117690255df9def00ee48fab196a70361d5739cf14c6184472) |
| Tachi | Contract | [0xeea45d77…](https://signet.tachibtcscan.com/address/0xeea45d77cd31f7394dcc429a777331ad00fce6a5) |
| Uniswap | 0.001 ETH to WETH on Base Sepolia, via the Trade API | [0x39b08fee…](https://sepolia.basescan.org/tx/0x39b08fee7a15aacef2fe1f0f30cc0641d885ab231e45276dddb21d50e7b85e94) |
| Uniswap | Agent wallet | [0xAaa8c13a…](https://sepolia.basescan.org/address/0xAaa8c13a0F7FA92beD7f2BF79eBC42D9cC84387b) |

## What runs where

The agent checks the macaroon, the preimage, the sat cap, and the swap max on its own.

Tachi is the place the mandate is deployed. Gas comes from the sender's virtual outputs. The contract address and transaction hash are on the redeem response once a funded key is set. Explorer: [signet.tachibtcscan.com](https://signet.tachibtcscan.com).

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

The Tachi key and the Uniswap API key stay in the environment. The page never receives them.

`AgentMandate` will not record a spend above the remaining cap, and it will not record the same reference twice. `SwapGate` will not approve Permit2 for more than the requested amount, and that amount cannot exceed `maxAmount`. The gate checks the router selector and does not decode the inner Universal Router commands. The Permit2 allowance is the bound on what the router can pull from the gate.

A Signet deploy needs a funded virtual output. Restarting the process drops unpaid challenges, because the macaroon root is generated at boot unless you keep the process up. The Bloxchain file still has to be broadcast by a person.
