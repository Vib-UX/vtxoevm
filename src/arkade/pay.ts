/**
 * Pays a BOLT11 invoice from an Arkade wallet.
 * `pay` funds a virtual output the solver can claim only after it pays the invoice.
 * The preimage comes back on the result when the wallet exposes it.
 */
export type ArkadePayer = {
  pay(bolt11: string, opts: { maxFee: { amount: bigint; asset: string } }): Promise<unknown>;
};

const ARKADE_BTC = "arkade:bitcoin/slip44:0";

export async function payWithArkade(client: ArkadePayer, bolt11: string, maxFeeSats = 500n): Promise<string> {
  if (!bolt11.startsWith("ln")) {
    throw new Error("Arkade pay expects a BOLT11 invoice. A memory invoice is paid by the local demo wallet.");
  }
  const result = await client.pay(bolt11, {
    maxFee: { amount: maxFeeSats, asset: ARKADE_BTC },
  });
  const preimage = findPreimage(result);
  if (!preimage) {
    throw new Error(
      "Arkade finished the payment without putting a preimage on the result. Redeem with the preimage from the wallet that paid the invoice.",
    );
  }
  return preimage;
}

function findPreimage(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  if ("preimage" in value && typeof value.preimage === "string" && /^[0-9a-fA-F]{64}$/.test(value.preimage)) {
    return value.preimage.toLowerCase();
  }
  for (const nested of Object.values(value)) {
    const found = findPreimage(nested);
    if (found) return found;
  }
  return undefined;
}
