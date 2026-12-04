import { createHmac, timingSafeEqual } from "node:crypto";

export type Caveats = {
  paymentHash: string;
  initCodeHash: string;
  capSats: bigint;
  actionHash: string;
  invoiceSats: bigint;
  expires: number;
};

const FIELDS = [
  "payment_hash",
  "init_code_hash",
  "cap_sats",
  "action_hash",
  "invoice_sats",
  "expires",
] as const;

function caveatLines(caveats: Caveats): string[] {
  return [
    `payment_hash = ${caveats.paymentHash}`,
    `init_code_hash = ${caveats.initCodeHash}`,
    `cap_sats = ${caveats.capSats.toString()}`,
    `action_hash = ${caveats.actionHash}`,
    `invoice_sats = ${caveats.invoiceSats.toString()}`,
    `expires = ${caveats.expires}`,
  ];
}

function sign(rootKey: Buffer, id: string, lines: string[]): Buffer {
  let sig = createHmac("sha256", rootKey).update(id).digest();
  for (const line of lines) sig = createHmac("sha256", sig).update(line).digest();
  return sig;
}

/** HMAC macaroon. Each caveat is chained into the signature, L402-style. */
export function mintMacaroon(rootKey: Buffer, id: string, caveats: Caveats): string {
  const lines = caveatLines(caveats);
  const sig = sign(rootKey, id, lines);
  return [Buffer.from(id).toString("base64url"), ...lines.map((line) => Buffer.from(line).toString("base64url")), sig.toString("base64url")].join(
    ".",
  );
}

export function verifyMacaroon(rootKey: Buffer, token: string, now = Math.floor(Date.now() / 1000)): Caveats {
  const parts = token.split(".");
  if (parts.length !== FIELDS.length + 2) throw new Error("macaroon is malformed");
  const id = Buffer.from(parts[0], "base64url").toString("utf8");
  const lines = parts.slice(1, -1).map((part) => Buffer.from(part, "base64url").toString("utf8"));
  const given = Buffer.from(parts[parts.length - 1], "base64url");
  const expected = sign(rootKey, id, lines);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new Error("macaroon signature does not match");
  }
  const map = new Map<string, string>();
  for (const line of lines) {
    const split = line.indexOf(" = ");
    if (split < 0) throw new Error("macaroon caveat is malformed");
    map.set(line.slice(0, split), line.slice(split + 3));
  }
  const expires = Number(map.get("expires"));
  if (!Number.isFinite(expires) || expires < now) throw new Error("macaroon is expired");
  const capSats = BigInt(map.get("cap_sats") ?? "");
  const invoiceSats = BigInt(map.get("invoice_sats") ?? "");
  const paymentHash = map.get("payment_hash") ?? "";
  const initCodeHash = map.get("init_code_hash") ?? "";
  const action = map.get("action_hash") ?? "";
  if (!/^[0-9a-f]{64}$/.test(paymentHash)) throw new Error("payment hash caveat is malformed");
  if (!/^0x[0-9a-f]{64}$/.test(initCodeHash)) throw new Error("init code caveat is malformed");
  if (!/^0x[0-9a-f]{64}$/.test(action)) throw new Error("action hash caveat is malformed");
  return { paymentHash, initCodeHash, capSats, actionHash: action, invoiceSats, expires };
}
