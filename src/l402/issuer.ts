import { createHash, randomBytes } from "node:crypto";

export type Invoice = {
  paymentHash: string;
  invoice: string;
  kind: "memory" | "bolt11";
};

export interface InvoiceIssuer {
  create(amountSats: bigint, memo: string): Promise<Invoice>;
}

/**
 * Stands in for a Lightning node during the local demo.
 * The preimage stays here. HTTP handlers never receive it.
 * The in-process payer, which stands in for the Arkade wallet, reads it back.
 */
export class MemoryIssuer implements InvoiceIssuer {
  readonly #preimages = new Map<string, string>();

  async create(amountSats: bigint, memo: string): Promise<Invoice> {
    const preimage = randomBytes(32);
    const paymentHash = createHash("sha256").update(preimage).digest("hex");
    this.#preimages.set(paymentHash, preimage.toString("hex"));
    return {
      paymentHash,
      kind: "memory",
      invoice: `memory:${amountSats.toString()}:${paymentHash}:${encodeURIComponent(memo)}`,
    };
  }

  /** The local wallet's view of a payment it just completed. */
  preimageFor(paymentHash: string): string | undefined {
    return this.#preimages.get(paymentHash);
  }
}

type FetchLike = typeof fetch;

/** BOLT11 invoices from an LND node. The node keeps the preimage; the payer brings it back. */
export class LndIssuer implements InvoiceIssuer {
  readonly url: string;
  readonly macaroon: string;

  constructor(url: string, macaroon: string) {
    this.url = url;
    this.macaroon = macaroon;
  }

  create(amountSats: bigint, memo: string): Promise<Invoice> {
    return createLndInvoice(this.url, this.macaroon, amountSats, memo);
  }
}

/** Creates a BOLT11 invoice on an LND REST socket. The node keeps the preimage. */
export async function createLndInvoice(
  url: string,
  macaroon: string,
  amountSats: bigint,
  memo: string,
  fetchImpl: FetchLike = fetch,
): Promise<Invoice> {
  const response = await fetchImpl(`${url.replace(/\/$/, "")}/v1/invoices`, {
    method: "POST",
    headers: {
      "Grpc-Metadata-macaroon": macaroon,
      "content-type": "application/json",
    },
    body: JSON.stringify({ value: amountSats.toString(), memo }),
  });
  if (!response.ok) throw new Error(`LND invoice failed: ${response.status}`);
  const body = (await response.json()) as { r_hash?: string; payment_request?: string };
  if (!body.r_hash || !body.payment_request) throw new Error("LND invoice response is missing the hash");
  const paymentHash = Buffer.from(body.r_hash, "base64").toString("hex");
  return { paymentHash, invoice: body.payment_request, kind: "bolt11" };
}
