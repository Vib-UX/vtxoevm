import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { p2trAddress, taprootOutputKey } from "../src/tachi/address.ts";
import { actionHash, BASE_SEPOLIA } from "../src/constants.ts";
import { payWithArkade } from "../src/arkade/pay.ts";
import { MemoryIssuer } from "../src/l402/issuer.ts";
import { mintMacaroon, verifyMacaroon } from "../src/l402/macaroon.ts";
import { paymentHashOf, redeemL402 } from "../src/l402/redeem.ts";
import { bloxFile } from "../src/bloxchain/file.ts";
import { keyFromHex, prepareDeploy } from "../src/tachi/deploy.ts";
import { quoteSwap } from "../src/uniswap/quote.ts";
import { mapRecentTrades } from "../src/uniswap/recent.ts";
import { formatEth } from "../src/uniswap/wallet.ts";
import { VtxoEvm } from "../src/service.ts";
import { maxGasFeeSats } from "@tachibtc/tachi-sdk-ts";

const root = Buffer.from("test-root");

describe("signet address", () => {
  it("matches the BIP86 test vector", () => {
    const internal = Uint8Array.from(Buffer.from("cc8a4bc64d897bddc5fbc2f670f7a8ba0b386779106cf1223c6fc5d7cd6fc115", "hex"));
    assert.equal(
      p2trAddress(taprootOutputKey(internal), "bc"),
      "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr",
    );
  });
});

describe("action hash", () => {
  it("matches solidity abi.encode", () => {
    const hash = actionHash({
      router: BASE_SEPOLIA.router,
      tokenIn: BASE_SEPOLIA.usdc,
      tokenOut: BASE_SEPOLIA.weth,
      maxAmount: 1_000_000n,
      capSats: 50_000n,
    });
    const encoded = execFileSync(
      "cast",
      [
        "abi-encode",
        "f(address,address,address,uint256,uint256)",
        BASE_SEPOLIA.router,
        BASE_SEPOLIA.usdc,
        BASE_SEPOLIA.weth,
        "1000000",
        "50000",
      ],
      { encoding: "utf8" },
    ).trim();
    const fromCast = execFileSync("cast", ["keccak", encoded], { encoding: "utf8" }).trim();
    assert.equal(hash, fromCast);
  });
});

describe("l402", () => {
  it("redeems a preimage and rejects a different one", async () => {
    const issuer = new MemoryIssuer();
    const invoice = await issuer.create(1000n, "deploy");
    const preimage = issuer.preimageFor(invoice.paymentHash);
    assert.ok(preimage);
    assert.equal(paymentHashOf(preimage), invoice.paymentHash);
    const token = mintMacaroon(root, "id", {
      paymentHash: invoice.paymentHash,
      initCodeHash: `0x${"ab".repeat(32)}`,
      capSats: 50_000n,
      actionHash: `0x${"cd".repeat(32)}`,
      invoiceSats: 1000n,
      expires: 4_000_000_000,
    });
    const redeemed = redeemL402(root, `L402 ${token}:${preimage}`, 1_700_000_000);
    assert.equal(redeemed.caveats.capSats, 50_000n);
    assert.throws(() => redeemL402(root, `L402 ${token}:${"00".repeat(32)}`, 1_700_000_000));
  });

  it("rejects a tampered caveat", () => {
    const token = mintMacaroon(root, "id", {
      paymentHash: "11".repeat(32),
      initCodeHash: `0x${"ab".repeat(32)}`,
      capSats: 10n,
      actionHash: `0x${"cd".repeat(32)}`,
      invoiceSats: 1000n,
      expires: 4_000_000_000,
    });
    const parts = token.split(".");
    parts[3] = Buffer.from("cap_sats = 11").toString("base64url");
    assert.throws(() => verifyMacaroon(root, parts.join("."), 1));
  });
});

describe("mandate deploy plan", () => {
  it("builds a Tachi deploy that spends virtual outputs for gas", () => {
    const key = keyFromHex("1".repeat(64));
    const initCode = `0x${"60".repeat(32)}` as const;
    const tx = prepareDeploy({
      pubKeyHex: key.pubKeyHex,
      inputs: ["22".repeat(32)],
      change: 900n,
      nonce: 0n,
      gasLimit: 200_000n,
      initCode,
    });
    assert.equal(tx.type, 8);
    assert.equal(maxGasFeeSats(tx), 200n);
    assert.equal(tx.outputs[0]?.amount, 900n);
    assert.equal(key.pubKeyHex.length, 64);
  });
});

describe("uniswap and bloxchain", () => {
  it("refuses a quote over the max before calling the api", async () => {
    let called = false;
    await assert.rejects(
      () =>
        quoteSwap(
          {
            apiKey: "test",
            swapper: "0x0000000000000000000000000000000000000001",
            amount: 2n,
            parts: {
              router: BASE_SEPOLIA.router,
              tokenIn: BASE_SEPOLIA.usdc,
              tokenOut: BASE_SEPOLIA.weth,
              maxAmount: 1n,
              capSats: 10n,
            },
          },
          async () => {
            called = true;
            throw new Error("should not fetch");
          },
        ),
    );
    assert.equal(called, false);
  });

  it("keeps recent successful Trade API router swaps", () => {
    const swaps = mapRecentTrades([
      { hash: "0xabc", method: "execute", status: "ok", timestamp: "2026-12-06T14:52:21.000000Z" },
      { hash: "0xdef", method: "execute", status: "error", timestamp: "2026-12-06T14:52:21.000000Z" },
      { method: "approve", status: "ok", hash: "0x123" },
    ]);
    assert.equal(swaps.length, 1);
    assert.equal(swaps[0].hash, "0xabc");
    assert.equal(swaps[0].at, "2026-12-06 14:52:21 UTC");
    assert.equal(swaps[0].url, "https://sepolia.basescan.org/tx/0xabc");
  });

  it("formats the agent wallet ether balance", () => {
    assert.equal(formatEth(1_000_000_000_000_000_000n), "1");
    assert.equal(formatEth(1_500_000_000_000_000n), "0.0015");
  });

  it("writes a blox file only inside the max and only with a signature", () => {
    assert.throws(() =>
      bloxFile({
        amount: 5n,
        maxAmount: 4n,
        chainId: 84532,
        account: "0x0000000000000000000000000000000000000001",
        signer: "0x0000000000000000000000000000000000000002",
        deadline: 1,
        payload: { signature: "0xabc" },
        summary: "too big",
      }),
    );
    const file = bloxFile({
      amount: 1n,
      maxAmount: 4n,
      chainId: 84532,
      account: "0x0000000000000000000000000000000000000001",
      signer: "0x0000000000000000000000000000000000000002",
      deadline: 1,
      payload: { signature: "0xabc", txId: 7n },
      summary: "one unit",
    });
    assert.equal(file.format, "bloxchain/portable-signed-meta-tx");
    assert.equal(file.payload.txId, "7");
    assert.equal(file.presentation.signerRole, "LIGHTNING_AGENT");
  });
});

describe("arkade", () => {
  it("reads the preimage the wallet returns after pay", async () => {
    const preimage = "ab".repeat(32);
    const got = await payWithArkade(
      {
        async pay(bolt11: string) {
          assert.equal(bolt11.startsWith("ln"), true);
          return { swap: { preimage } };
        },
      },
      "lnbc1000n1example",
    );
    assert.equal(got, preimage);
  });
});

describe("service", () => {
  it("deploys an agent after the lightning preimage and rejects the over-cap spend", async () => {
    const issuer = new MemoryIssuer();
    const app = new VtxoEvm({ issuer, rootKey: root });
    const { status, challenge } = await app.requestDeploy({
      capSats: 50_000n,
      maxAmount: 1_000_000n,
      tokenIn: BASE_SEPOLIA.usdc,
      tokenOut: BASE_SEPOLIA.weth,
      router: BASE_SEPOLIA.router,
    });
    assert.equal(status, 402);
    const preimage = issuer.preimageFor(challenge.paymentHash);
    assert.ok(preimage);
    const paid = await app.redeem(`L402 ${challenge.macaroon}:${preimage}`);
    assert.equal(paid.status, "authorized");
    assert.equal(app.previewSpend(paid.paymentHash, 1_000n).decision, "allow");
    assert.equal(app.previewSpend(paid.paymentHash, 50_001n).decision, "reject");
    assert.equal((await app.swap(paid.paymentHash, 1n)).decision, "allow");
    assert.equal((await app.swap(paid.paymentHash, 1_000_001n)).decision, "reject");
    await assert.rejects(() => app.redeem("L402 not-a-token:00"));
  });

  it("treats the Arkade self payment as the Lightning 402 and authorizes the deploy", async () => {
    const app = new VtxoEvm({ issuer: new MemoryIssuer(), rootKey: root });
    const { challenge } = await app.requestDeploy({
      capSats: 50_000n,
      maxAmount: 1_000_000n,
      tokenIn: BASE_SEPOLIA.usdc,
      tokenOut: BASE_SEPOLIA.weth,
      router: BASE_SEPOLIA.router,
    });
    const paid = await app.deployAfterPayment(challenge.paymentHash);
    assert.equal(paid.status, "authorized");
    assert.equal((await app.deployAfterPayment(challenge.paymentHash)).status, "authorized");
  });
});
