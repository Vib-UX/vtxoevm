import { createHash } from "node:crypto";
import { verifyMacaroon, type Caveats } from "./macaroon.ts";

export function paymentHashOf(preimageHex: string): string {
  const raw = preimageHex.startsWith("0x") ? preimageHex.slice(2) : preimageHex;
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) throw new Error("preimage must be 32 bytes hex");
  return createHash("sha256").update(Buffer.from(raw, "hex")).digest("hex");
}

export function parseL402(header: string | undefined): { token: string; preimage: string } {
  if (!header) throw new Error("Authorization header is missing");
  const match = header.match(/^L402\s+(\S+):([0-9a-fA-F]{64})$/);
  if (!match) throw new Error("Authorization must be L402 <macaroon>:<preimage>");
  return { token: match[1], preimage: match[2].toLowerCase() };
}

/** The preimage proves the invoice was paid. The macaroon proves which deploy it paid for. */
export function redeemL402(rootKey: Buffer, header: string | undefined, now?: number): { caveats: Caveats; preimage: string } {
  const { token, preimage } = parseL402(header);
  const caveats = verifyMacaroon(rootKey, token, now);
  const hash = paymentHashOf(preimage);
  if (hash !== caveats.paymentHash) throw new Error("preimage does not match the invoice");
  return { caveats, preimage };
}
