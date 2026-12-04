# Feedback

Repo: VtxoEVM. Deploying agents on EVM using VTXO.

## Uniswap

We used the Trading API on Base Sepolia (chain id 84532).

- `POST https://trade-api.gateway.uniswap.org/v1/quote` with `type: EXACT_INPUT`, the mandate's token pair, and `swapper` set from `SWAPPER`.
- `x-universal-router-version: 2.1.2`. The router we bind into the action hash is `0x8702463e73f74d0b6765aBceb314Ef07aCb92650`.
- `X-Agent-Info` is `{"decision_origin":"autonomous","integration_name":"vtxoevm","version":"0.1.0"}`. The header is sent on `/quote` and `/swap`.
- `POST /v1/swap` runs when `routing` is `CLASSIC`, `WRAP`, `UNWRAP`, or `BRIDGE` and the quote has no `permitData`. The returned `swap.data` must start with Universal Router `execute` (`0x3593564c`) before `SwapGate` will forward it.
- Amounts above the mandate max never reach the API. `src/uniswap/quote.ts` throws first.

The API key stays on the server. A quote that returns `permitData` waits for the swapper's Permit2 signature. The Lightning key does not sign that message.

What we would use next is a funded `SwapGate` as `swapper`, so the unsigned swap from `/swap` is the calldata `execute` forwards. Testnet liquidity and the Permit2 step are the parts that need a funded account before a live fill.

Form: https://developers.uniswap.org/hackathon-feedback

## Bloxchain

We used the portable signed-file format and a governed action, with the chain as the check.

- The file format is `bloxchain/portable-signed-meta-tx`, version 1. `src/bloxchain/file.ts` writes `presentation`, `context`, and a payload whose numbers are decimal strings.
- `context.chainId` is 84532. The signer role in the file is `LIGHTNING_AGENT`.
- The account should register one action, `SwapGate.execute`, grant that role the Request step only, and allowlist `SwapGate`. Owner, Broadcaster, and Recovery stay with a person.
- `SwapGate` reverts with `OverMax` above the amount committed at deploy, and with `BadSelector` when the calldata is not Universal Router `execute`. An in-policy call approves Permit2 for the exact amount and forwards it.
- The file is imported at Approvals → Import signed file and broadcast by a wallet that may submit. The agent does not hold that wallet.

Bloxchain recovers an Ethereum signature. The Lightning payment is the macaroon plus preimage, and the action hash from that payment is stored on the Tachi mandate and on `SwapGate`. We would like a documented way to attach an external payment hash to a meta-transaction the Platform still decodes in the preview.

Form: https://forms.gle/DKkTisEkeEeh7nay7
