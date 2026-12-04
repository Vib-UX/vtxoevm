import { readFileSync, existsSync } from "node:fs";
import { encodePacked, keccak256 } from "viem";
import { actionHash, BASE_SEPOLIA } from "../src/constants.ts";
import { deployMandate, keyFromHex, mandateBytecode, mandateInitCode, signetClient } from "../src/tachi/deploy.ts";

loadEnv();

const depositSats = BigInt(process.env.ARKADE_DEPOSIT_SATS ?? "670");
const vtxo = process.env.ARKADE_VTXO ?? "";
if (!/^[0-9a-f]{64}$/.test(vtxo)) throw new Error("ARKADE_VTXO must be the 32-byte deposit id");
const paymentHash = keccak256(encodePacked(["string"], [`arkade-vtxo:${vtxo}`]));
const hash = actionHash({
  router: BASE_SEPOLIA.router,
  tokenIn: BASE_SEPOLIA.usdc,
  tokenOut: BASE_SEPOLIA.weth,
  maxAmount: 1_000_000n,
  capSats: depositSats,
});
const account = keyFromHex(process.env.TACHI_PRIVATE_KEY ?? "");
const initCode = mandateInitCode(await mandateBytecode(), paymentHash, depositSats, hash);
const deployed = await deployMandate(signetClient(), account, initCode);

console.log("arkade", process.env.ARKADE_ADDRESS);
console.log("deposit vtxo", vtxo);
console.log("deposit sats", depositSats.toString());
console.log("payment hash", paymentHash);
console.log("contract", deployed.contractAddress);
console.log("tx", deployed.txHash);
console.log("explorer", `https://signet.tachibtcscan.com/tx/${deployed.txHash}`);

function loadEnv(): void {
  const path = new URL("../.env", import.meta.url);
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const name = trimmed.slice(0, eq);
    let value = trimmed.slice(eq + 1);
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (process.env[name] === undefined) process.env[name] = value;
  }
}
