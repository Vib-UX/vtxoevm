import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { TachiClient } from "@tachibtc/tachi-sdk-ts";
import { actionHash, BASE_SEPOLIA } from "../src/constants.ts";
import { p2trAddress } from "../src/tachi/address.ts";
import { keyFromHex, mandateBytecode, mandateInitCode, deployMandate, signetClient } from "../src/tachi/deploy.ts";
import { keccak256 } from "viem";

loadEnv();

const rpc = process.env.TACHI_RPC || "https://rpc-signet.tachibtc.com";
if (!process.env.TACHI_PRIVATE_KEY) {
  const key = randomBytes(32).toString("hex");
  const path = new URL("../.env", import.meta.url);
  const base = existsSync(path) ? readFileSync(path, "utf8") : readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  const next = base.includes("TACHI_PRIVATE_KEY=")
    ? base.replace(/TACHI_PRIVATE_KEY=.*/, `TACHI_PRIVATE_KEY=${key}`)
    : `${base.trim()}\nTACHI_PRIVATE_KEY=${key}\n`;
  writeFileSync(path, next.endsWith("\n") ? next : `${next}\n`);
  process.env.TACHI_PRIVATE_KEY = key;
}

const account = keyFromHex(process.env.TACHI_PRIVATE_KEY);
const client = new TachiClient({ baseUrl: rpc });
const receive = p2trAddress(Buffer.from(account.pubKeyHex, "hex"), "tb");
const balance = await client.getBalance(account.pubKeyHex).catch(() => null);
const vtxos = await client.getAddressVtxos(account.pubKeyHex);

console.log("network", rpc);
console.log("receive", receive);
console.log("evm", account.evmAddress);
console.log("spendable vtxos", vtxos.vtxos.filter((vtxo) => !vtxo.spent && !vtxo.locked).length);
console.log("balance sats", balance?.available_sat ?? 0);

if (process.argv.includes("--deploy")) {
  const open = vtxos.vtxos.filter((vtxo) => !vtxo.spent && !vtxo.locked);
  if (open.length === 0) {
    console.log("no virtual outputs yet. Fund the signet address, then run this again with --deploy.");
    process.exit(0);
  }
  const hash = actionHash({
    router: BASE_SEPOLIA.router,
    tokenIn: BASE_SEPOLIA.usdc,
    tokenOut: BASE_SEPOLIA.weth,
    maxAmount: 1_000_000n,
    capSats: 50_000n,
  });
  const paymentHash = keccak256(new TextEncoder().encode("vtxoevm-signet"));
  const initCode = mandateInitCode(await mandateBytecode(), paymentHash, 50_000n, hash);
  const deployed = await deployMandate(signetClient(rpc), account, initCode);
  console.log("contract", deployed.contractAddress);
  console.log("tx", deployed.txHash);
  console.log("explorer", `https://signet.tachibtcscan.com/tx/${deployed.txHash}`);
}

function loadEnv(): void {
  const path = new URL("../.env", import.meta.url);
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq);
    if (process.env[key] === undefined) process.env[key] = trimmed.slice(eq + 1);
  }
}
