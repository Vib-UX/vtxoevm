import type { Hex } from "viem";

export type BloxFile = {
  format: "bloxchain/portable-signed-meta-tx";
  version: 1;
  exportedAt: string;
  presentation: {
    title: string;
    summary: string;
    operationName: string;
    workflowPath: string;
    signerRole: string;
  };
  context: {
    chainId: number;
    verifyingContract: Hex;
    signer: Hex;
    txId: string;
    deadline: number;
  };
  payload: Record<string, string>;
};

function decimals(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(value);
  return String(value);
}

/** The Platform imports this file from Approvals. The person broadcasts it. */
export function bloxFile(args: {
  amount: bigint;
  maxAmount: bigint;
  chainId: number;
  account: Hex;
  signer: Hex;
  deadline: number;
  payload: Record<string, unknown>;
  summary: string;
}): BloxFile {
  if (args.amount <= 0n) throw new Error("swap amount is zero");
  if (args.amount > args.maxAmount) throw new Error(`swap amount ${args.amount} is over the mandate max ${args.maxAmount}`);
  const payload = Object.fromEntries(Object.entries(args.payload).map(([key, value]) => [key, decimals(value)]));
  if (!payload.signature) throw new Error("signed payload is missing signature");
  return {
    format: "bloxchain/portable-signed-meta-tx",
    version: 1,
    exportedAt: new Date().toISOString(),
    presentation: {
      title: "Swap inside the VtxoEVM mandate",
      summary: args.summary,
      operationName: "SWAP",
      workflowPath: "One signature",
      signerRole: "LIGHTNING_AGENT",
    },
    context: {
      chainId: args.chainId,
      verifyingContract: args.account,
      signer: args.signer,
      txId: payload.txId ?? "0",
      deadline: args.deadline,
    },
    payload,
  };
}
