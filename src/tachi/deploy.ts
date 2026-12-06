import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import {
  buildCallTx,
  buildDeployTx,
  contractAddress,
  evmAddressFromPubKey,
  evmTxHash,
  maxGasFeeSats,
  signEVMTx,
  TachiClient,
  type EVMTx,
  type VTXOItem,
} from "@tachibtc/tachi-sdk-ts";
import { encodeDeployData, encodeFunctionData, type Hex } from "viem";
import { TACHI_SIGNET } from "../constants.ts";
import { projectRoot } from "../root.ts";
import artifact from "./AgentMandate.artifact.json" with { type: "json" };

export const mandateAbi = [
  {
    type: "constructor",
    inputs: [
      { name: "paymentHash_", type: "bytes32" },
      { name: "capSats_", type: "uint256" },
      { name: "actionHash_", type: "bytes32" },
    ],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "spend",
    inputs: [
      { name: "ref", type: "bytes32" },
      { name: "sats", type: "uint256" },
    ],
    outputs: [{ name: "left", type: "uint256" }],
    stateMutability: "nonpayable",
  },
] as const;

export const swapGateAbi = [
  {
    type: "function",
    name: "execute",
    inputs: [
      { name: "amount", type: "uint256" },
      { name: "data", type: "bytes" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

export async function mandateBytecode(): Promise<Hex> {
  try {
    const path = join(projectRoot(), "out", "AgentMandate.sol", "AgentMandate.json");
    const json = JSON.parse(await readFile(path, "utf8")) as { bytecode: { object: Hex } };
    return json.bytecode.object;
  } catch {
    return artifact.bytecode.object as Hex;
  }
}

export function mandateInitCode(bytecode: Hex, paymentHash: Hex, capSats: bigint, actionHash: Hex): Hex {
  return encodeDeployData({
    abi: mandateAbi,
    bytecode,
    args: [paymentHash, capSats, actionHash],
  });
}

export function spendCalldata(ref: Hex, sats: bigint): Hex {
  return encodeFunctionData({
    abi: mandateAbi,
    functionName: "spend",
    args: [ref, sats],
  });
}

export function swapCalldata(amount: bigint, routerData: Hex): Hex {
  return encodeFunctionData({
    abi: swapGateAbi,
    functionName: "execute",
    args: [amount, routerData],
  });
}

export type TachiKey = {
  secret: Uint8Array;
  pubKeyHex: string;
  evmAddress: string;
  signer: (sigHash: Uint8Array) => Uint8Array;
};

export function keyFromHex(privateKeyHex: string): TachiKey {
  const raw = privateKeyHex.startsWith("0x") ? privateKeyHex.slice(2) : privateKeyHex;
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) throw new Error("TACHI_PRIVATE_KEY must be 32 bytes hex");
  const secret = Uint8Array.from(Buffer.from(raw, "hex"));
  const pub = schnorr.getPublicKey(secret);
  const pubKeyHex = Buffer.from(pub).toString("hex");
  return {
    secret,
    pubKeyHex,
    evmAddress: evmAddressFromPubKey(pubKeyHex),
    signer: (sigHash) => schnorr.sign(sigHash, secret),
  };
}

export function selectVtxos(vtxos: VTXOItem[], feeSats: bigint): { inputs: string[]; change: bigint } {
  const open = vtxos.filter((vtxo) => !vtxo.spent && !vtxo.locked);
  const inputs: string[] = [];
  let sum = 0n;
  for (const vtxo of [...open].sort((a, b) => b.amount - a.amount)) {
    inputs.push(vtxo.id);
    sum += BigInt(vtxo.amount);
    if (sum >= feeSats) break;
  }
  if (sum < feeSats) {
    throw new Error(`Tachi virtual outputs hold ${sum} sats and this deploy sets aside ${feeSats}`);
  }
  return { inputs, change: sum - feeSats };
}

export function prepareDeploy(args: {
  pubKeyHex: string;
  inputs: string[];
  change: bigint;
  nonce: bigint;
  gasLimit: bigint;
  initCode: Hex;
}): EVMTx {
  return buildDeployTx({
    inputs: args.inputs,
    outputs: args.change > 0n ? [{ owner: args.pubKeyHex, amount: args.change }] : [],
    pubKey: args.pubKeyHex,
    nonce: args.nonce,
    gasLimit: args.gasLimit,
    gasPrice: 1n,
    initCode: args.initCode,
  });
}

export type DeployedMandate = {
  contractAddress: string;
  txHash: string;
  gasSetAside: bigint;
};

type CheckTx = { code?: number; log?: string };

export async function deployMandate(client: TachiClient, key: TachiKey, initCode: Hex): Promise<DeployedMandate> {
  const sim = await client.evmCall({ from: key.evmAddress, data: initCode });
  if (sim.status !== 1) throw new Error(sim.error ?? "deploy simulation reverted");
  const gasLimit = BigInt(Math.min(1_000_000, Math.ceil(sim.gas_used * 1.2)));
  const fee = maxGasFeeSats({ gasLimit, gasPrice: 1n });
  const { vtxos } = await client.getAddressVtxos(key.pubKeyHex);
  const selected = selectVtxos(vtxos, fee);
  const nonce = await client.getEvmNonce(key.pubKeyHex);
  const unsigned = prepareDeploy({
    pubKeyHex: key.pubKeyHex,
    inputs: selected.inputs,
    change: selected.change,
    nonce,
    gasLimit,
    initCode,
  });
  const signed = await signEVMTx(unsigned, key.signer);
  const sent = await client.sendEvmTx(signed);
  const check = sent.result as CheckTx;
  if (check.code !== 0) throw new Error(`Tachi rejected the deploy: ${check.log ?? "unknown"}`);
  const txHash = await evmTxHash(signed);
  const receipt = await waitForReceipt(client, txHash);
  if (receipt.status !== 1) throw new Error(receipt.error ?? "deploy reverted on Tachi");
  return {
    contractAddress: receipt.contract_address ?? contractAddress(key.evmAddress, nonce),
    txHash,
    gasSetAside: maxGasFeeSats(signed),
  };
}

export async function callMandate(
  client: TachiClient,
  key: TachiKey,
  to: string,
  data: Hex,
): Promise<{ txHash: string; status: 0 | 1; error?: string }> {
  const sim = await client.evmCall({ from: key.evmAddress, to, data });
  const gasLimit = BigInt(Math.min(1_000_000, Math.max(100_000, Math.ceil((sim.gas_used || 80_000) * 1.2))));
  const fee = maxGasFeeSats({ gasLimit, gasPrice: 1n });
  const { vtxos } = await client.getAddressVtxos(key.pubKeyHex);
  const selected = selectVtxos(vtxos, fee);
  const nonce = await client.getEvmNonce(key.pubKeyHex);
  const unsigned = buildCallTx({
    inputs: selected.inputs,
    outputs: selected.change > 0n ? [{ owner: key.pubKeyHex, amount: selected.change }] : [],
    pubKey: key.pubKeyHex,
    nonce,
    gasLimit,
    gasPrice: 1n,
    to,
    data,
  });
  const signed = await signEVMTx(unsigned, key.signer);
  const sent = await client.sendEvmTx(signed);
  const check = sent.result as CheckTx;
  if (check.code !== 0) throw new Error(`Tachi rejected the call: ${check.log ?? "unknown"}`);
  const txHash = await evmTxHash(signed);
  const receipt = await waitForReceipt(client, txHash);
  return { txHash, status: receipt.status, error: receipt.error };
}

async function waitForReceipt(client: TachiClient, hash: string) {
  for (let tries = 0; tries < 30; tries++) {
    try {
      return await client.getEvmReceipt(hash);
    } catch (error) {
      const pending = error instanceof Error && error.message.includes("no evm receipt for tx");
      if (!pending || tries === 29) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw new Error("Tachi receipt did not arrive");
}

export function signetClient(baseUrl = process.env.TACHI_RPC || TACHI_SIGNET): TachiClient {
  return new TachiClient({ baseUrl });
}
