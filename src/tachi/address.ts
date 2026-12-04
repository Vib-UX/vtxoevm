import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";

const CURVE_ORDER = schnorr.Point.Fn.ORDER;

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

/** BIP86 Taproot address. `outputKey` is the 32-byte key the coins are locked to. */
export function p2trAddress(outputKey: Uint8Array, hrp: "tb" | "bc" | "bcrt"): string {
  if (outputKey.length !== 32) throw new Error("taproot output key must be 32 bytes");
  const data = [1, ...convertBits(outputKey)];
  const checksum = createChecksum(hrp, data);
  return hrp + "1" + [...data, ...checksum].map((part) => CHARSET[part]).join("");
}

/**
 * Private key whose public key is the BIP86 output key.
 * Tachi virtual outputs are owned by that output key, so the signer has to be this key.
 */
export function tweakedPrivateKey(secret: Uint8Array): Uint8Array {
  const internal = schnorr.getPublicKey(secret);
  const compressed = secp256k1.getPublicKey(secret, true);
  let scalar = toBigInt(secret);
  if (compressed[0] === 3) scalar = (CURVE_ORDER - scalar) % CURVE_ORDER;
  const tweak = toBigInt(schnorr.utils.taggedHash("TapTweak", internal));
  const output = schnorr.utils.lift_x(toBigInt(internal)).add(schnorr.Point.BASE.multiply(tweak));
  let tweaked = (scalar + tweak) % CURVE_ORDER;
  if (output.y % 2n === 1n) tweaked = (CURVE_ORDER - tweaked) % CURVE_ORDER;
  return fromBigInt(tweaked);
}

/** Output key for a key-only Taproot address. Empty merkle root, as BIP86 specifies. */
export function taprootOutputKey(internalKey: Uint8Array): Uint8Array {
  const point = schnorr.utils.lift_x(toBigInt(internalKey));
  const tweak = toBigInt(schnorr.utils.taggedHash("TapTweak", internalKey));
  const output = point.add(schnorr.Point.BASE.multiply(tweak));
  return schnorr.utils.pointToBytes(output);
}

function createChecksum(hrp: string, data: number[]): number[] {
  const value = polymod([...expandHrp(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3;
  return [0, 1, 2, 3, 4, 5].map((index) => (value >> (5 * (5 - index))) & 31);
}

function polymod(values: number[]): number {
  let chk = 1;
  for (const value of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GENERATORS[i];
  }
  return chk;
}

function expandHrp(hrp: string): number[] {
  return [...hrp].map((char) => char.charCodeAt(0) >> 5).concat(0, [...hrp].map((char) => char.charCodeAt(0) & 31));
}

function convertBits(data: Uint8Array): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const value of data) {
    acc = (acc << 8) | value;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((acc >> bits) & 31);
    }
  }
  if (bits) out.push((acc << (5 - bits)) & 31);
  return out;
}

function toBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function fromBigInt(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}
