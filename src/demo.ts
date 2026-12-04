import { MemoryIssuer } from "./l402/issuer.ts";
import { VtxoEvm } from "./service.ts";
import { BASE_SEPOLIA } from "./constants.ts";

const issuer = new MemoryIssuer();
const app = new VtxoEvm({ issuer, rootKey: Buffer.from("vtxoevm-demo-root-key-32bytes!!") });

const { challenge } = await app.requestDeploy({
  capSats: 50_000n,
  maxAmount: 1_000_000n,
  tokenIn: BASE_SEPOLIA.usdc,
  tokenOut: BASE_SEPOLIA.weth,
  router: BASE_SEPOLIA.router,
});

const preimage = issuer.preimageFor(challenge.paymentHash);
if (!preimage) throw new Error("demo wallet has no preimage");

console.log("VtxoEVM");
console.log("Deploying agents on EVM using VTXO");
console.log("");
console.log("402 invoice", challenge.invoiceKind, challenge.invoiceSats, "sats");
console.log("payment hash", challenge.paymentHash);
console.log("action hash", challenge.actionHash);
console.log("");

const paid = await app.redeem(`L402 ${challenge.macaroon}:${preimage}`);
console.log("redeemed", paid.status);
console.log("init code", paid.initCodeHash);

const allowed = app.previewSpend(paid.paymentHash, 1_000n);
const rejected = app.previewSpend(paid.paymentHash, 50_001n);
console.log("spend 1000 sats", allowed.decision, allowed.reason);
console.log("spend 50001 sats", rejected.decision, rejected.reason);

const swapOk = await app.swap(paid.paymentHash, 1_000n);
const swapNo = await app.swap(paid.paymentHash, 1_000_001n);
console.log("swap 1000", swapOk.decision, swapOk.reason);
console.log("swap 1000001", swapNo.decision, swapNo.reason);

if (allowed.decision !== "allow" || rejected.decision !== "reject" || swapOk.decision !== "allow" || swapNo.decision !== "reject") {
  process.exitCode = 1;
}
