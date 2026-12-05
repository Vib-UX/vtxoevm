import { randomBytes } from "node:crypto";
import { isAddress, keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { actionHash, BASE_SEPOLIA, DEPLOY_INVOICE_SATS } from "./constants.ts";
import { LndIssuer, MemoryIssuer, type InvoiceIssuer } from "./l402/issuer.ts";
import { mintMacaroon } from "./l402/macaroon.ts";
import { redeemL402 } from "./l402/redeem.ts";
import { bloxFile, type BloxFile } from "./bloxchain/file.ts";
import {
  callMandate,
  deployMandate,
  keyFromHex,
  mandateBytecode,
  mandateInitCode,
  signetClient,
  spendCalldata,
  swapCalldata,
  type TachiKey,
} from "./tachi/deploy.ts";
import { quoteSwap, routerDataFromSwap, swapCall } from "./uniswap/quote.ts";

export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type AgentRecord = {
  paymentHash: string;
  macaroon: string;
  invoice: string;
  invoiceKind: "memory" | "bolt11";
  invoiceSats: string;
  capSats: string;
  maxAmount: string;
  tokenIn: Hex;
  tokenOut: Hex;
  router: Hex;
  chainId: number;
  actionHash: Hex;
  initCodeHash: Hex;
  status: "payment_required" | "deployed" | "authorized";
  contractAddress?: string;
  txHash?: string;
  gasSetAside?: string;
  createdAt: string;
};

type RequestInput = {
  capSats: bigint;
  maxAmount: bigint;
  tokenIn: Hex;
  tokenOut: Hex;
  router: Hex;
};

export type ServiceOptions = {
  rootKey?: Buffer;
  issuer?: InvoiceIssuer;
  tachiKey?: TachiKey;
  uniswapApiKey?: string;
  swapper?: Hex;
  now?: () => number;
};

export class VtxoEvm {
  readonly rootKey: Buffer;
  readonly issuer: InvoiceIssuer;
  readonly #records = new Map<string, AgentRecord>();
  readonly #initCode = new Map<string, Hex>();
  readonly #tachiKey?: TachiKey;
  readonly #uniswapApiKey?: string;
  readonly #swapper?: Hex;
  readonly #now: () => number;
  #bytecode?: Hex;

  constructor(options: ServiceOptions = {}) {
    this.rootKey = options.rootKey ?? randomBytes(32);
    this.issuer = options.issuer ?? new MemoryIssuer();
    this.#tachiKey = options.tachiKey;
    this.#uniswapApiKey = options.uniswapApiKey;
    this.#swapper = options.swapper;
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  get demoPayAvailable(): boolean {
    return this.issuer instanceof MemoryIssuer;
  }

  list(): AgentRecord[] {
    return [...this.#records.values()];
  }

  get(paymentHash: string): AgentRecord {
    const record = this.#records.get(paymentHash);
    if (!record) throw new HttpError(404, "unknown payment");
    return record;
  }

  /** Local stand-in for the Arkade wallet. Refuses to run unless the issuer is the memory one. */
  demoPreimage(paymentHash: string): string {
    if (!(this.issuer instanceof MemoryIssuer)) {
      throw new HttpError(404, "this server is waiting on a real Lightning payment");
    }
    const preimage = this.issuer.preimageFor(paymentHash);
    if (!preimage) throw new HttpError(404, "unknown payment");
    return preimage;
  }

  async requestDeploy(input: RequestInput): Promise<{ status: 402; challenge: AgentRecord }> {
    if (input.capSats <= 0n || input.capSats > 100_000_000n) throw new HttpError(400, "capSats must be between 1 and 100000000");
    if (input.maxAmount <= 0n) throw new HttpError(400, "maxAmount must be positive");
    for (const address of [input.tokenIn, input.tokenOut, input.router]) {
      if (!isAddress(address)) throw new HttpError(400, `invalid address ${address}`);
    }
    const hash = actionHash({
      router: input.router,
      tokenIn: input.tokenIn,
      tokenOut: input.tokenOut,
      maxAmount: input.maxAmount,
      capSats: input.capSats,
    });
    const invoice = await this.issuer.create(DEPLOY_INVOICE_SATS, "VtxoEVM deploy");
    const bytecode = await this.bytecode();
    const initCode = mandateInitCode(bytecode, `0x${invoice.paymentHash}` as Hex, input.capSats, hash);
    const initCodeHash = keccak256(initCode);
    const expires = this.#now() + 60 * 60;
    const macaroon = mintMacaroon(this.rootKey, invoice.paymentHash, {
      paymentHash: invoice.paymentHash,
      initCodeHash,
      capSats: input.capSats,
      actionHash: hash,
      invoiceSats: DEPLOY_INVOICE_SATS,
      expires,
    });
    const record: AgentRecord = {
      paymentHash: invoice.paymentHash,
      macaroon,
      invoice: invoice.invoice,
      invoiceKind: invoice.kind,
      invoiceSats: DEPLOY_INVOICE_SATS.toString(),
      capSats: input.capSats.toString(),
      maxAmount: input.maxAmount.toString(),
      tokenIn: input.tokenIn,
      tokenOut: input.tokenOut,
      router: input.router,
      chainId: BASE_SEPOLIA.chainId,
      actionHash: hash,
      initCodeHash,
      status: "payment_required",
      createdAt: new Date(this.#now() * 1000).toISOString(),
    };
    this.#records.set(invoice.paymentHash, record);
    this.#initCode.set(invoice.paymentHash, initCode);
    return { status: 402, challenge: record };
  }

  async redeem(header: string | undefined): Promise<AgentRecord> {
    let redeemed;
    try {
      redeemed = redeemL402(this.rootKey, header, this.#now());
    } catch (error) {
      throw new HttpError(402, error instanceof Error ? error.message : "payment required");
    }
    const record = this.get(redeemed.caveats.paymentHash);
    if (record.status !== "payment_required") return record;
    if (redeemed.caveats.initCodeHash !== record.initCodeHash) throw new HttpError(402, "init code caveat does not match");
    if (redeemed.caveats.actionHash !== record.actionHash) throw new HttpError(402, "action caveat does not match");
    if (redeemed.caveats.capSats !== BigInt(record.capSats)) throw new HttpError(402, "cap caveat does not match");
    return this.#publish(record);
  }

  /** Deploys the mandate after the Arkade wallet pays the Lightning 402 request. */
  async deployAfterPayment(paymentHash: string): Promise<AgentRecord> {
    return this.#publish(this.get(paymentHash));
  }

  async #publish(record: AgentRecord): Promise<AgentRecord> {
    if (record.status !== "payment_required") return record;
    const initCode = this.#initCode.get(record.paymentHash);
    if (!initCode) throw new HttpError(500, "init code is missing");
    if (this.#tachiKey) {
      const deployed = await deployMandate(signetClient(), this.#tachiKey, initCode);
      record.status = "deployed";
      record.contractAddress = deployed.contractAddress;
      record.txHash = deployed.txHash;
      record.gasSetAside = deployed.gasSetAside.toString();
    } else {
      record.status = "authorized";
    }
    return record;
  }

  previewSpend(paymentHash: string, sats: bigint): { decision: "allow" | "reject"; reason: string; calldata: Hex } {
    const record = this.get(paymentHash);
    if (record.status === "payment_required") throw new HttpError(402, "pay the invoice first");
    const ref = record.actionHash;
    const calldata = spendCalldata(ref, sats);
    if (sats <= 0n) return { decision: "reject", reason: "amount is zero", calldata };
    if (sats > BigInt(record.capSats)) {
      return { decision: "reject", reason: `OverCap(${sats}, ${record.capSats})`, calldata };
    }
    return { decision: "allow", reason: `remaining ${BigInt(record.capSats) - sats}`, calldata };
  }

  async broadcastSpend(paymentHash: string, sats: bigint): Promise<{ decision: "allow" | "reject"; txHash?: string; error?: string }> {
    const preview = this.previewSpend(paymentHash, sats);
    const record = this.get(paymentHash);
    if (!this.#tachiKey || !record.contractAddress) return { decision: preview.decision };
    const result = await callMandate(signetClient(), this.#tachiKey, record.contractAddress, preview.calldata);
    return {
      decision: result.status === 1 ? "allow" : "reject",
      txHash: result.txHash,
      error: result.error,
    };
  }

  async swap(
    paymentHash: string,
    amount: bigint,
    permitSignature?: string,
  ): Promise<{
    decision: "allow" | "reject";
    reason: string;
    calldata?: Hex;
    quote?: Record<string, unknown>;
    file?: BloxFile;
  }> {
    const record = this.get(paymentHash);
    if (record.status === "payment_required") throw new HttpError(402, "pay the invoice first");
    if (amount <= 0n || amount > BigInt(record.maxAmount)) {
      return {
        decision: "reject",
        reason: amount <= 0n ? "amount is zero" : `OverMax(${amount}, ${record.maxAmount})`,
      };
    }
    const parts = {
      router: record.router,
      tokenIn: record.tokenIn,
      tokenOut: record.tokenOut,
      maxAmount: BigInt(record.maxAmount),
      capSats: BigInt(record.capSats),
    };
    if (!this.#uniswapApiKey || !this.#swapper) {
      return {
        decision: "allow",
        reason: "inside the max. Set UNISWAP_API_KEY and SWAPPER to fetch Trade API calldata.",
      };
    }
    const quote = await quoteSwap({
      apiKey: this.#uniswapApiKey,
      swapper: this.#swapper,
      amount,
      parts,
    });
    let calldata: Hex | undefined;
    if (!quote.permitData) {
      const swap = await swapCall(this.#uniswapApiKey, quote, permitSignature);
      const data = routerDataFromSwap(swap);
      if (data) calldata = swapCalldata(amount, data);
    }
    return {
      decision: "allow",
      reason: quote.permitData
        ? "quote needs a Permit2 signature from the swapper before /swap"
        : "quote is inside the mandate",
      calldata,
      quote,
    };
  }

  signedSwapFile(paymentHash: string, amount: bigint, payload: Record<string, unknown>, signer: Hex, deadline: number): BloxFile {
    const record = this.get(paymentHash);
    return bloxFile({
      amount,
      maxAmount: BigInt(record.maxAmount),
      chainId: record.chainId,
      account: this.#swapper ?? record.router,
      signer,
      deadline,
      payload,
      summary: `${amount} of ${record.tokenIn} through the router committed in ${record.actionHash}`,
    });
  }

  private async bytecode(): Promise<Hex> {
    if (!this.#bytecode) this.#bytecode = await mandateBytecode();
    return this.#bytecode;
  }
}

function envValue(name: string): string {
  let value = process.env[name]?.trim() ?? "";
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
  return value;
}

function agentAddressFromEnv(): Hex | undefined {
  const raw = envValue("AGENT_WALLET_KEY");
  if (!raw) return undefined;
  const key = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return undefined;
  return privateKeyToAccount(key).address;
}

export function serviceFromEnv(): VtxoEvm {
  const tachi = envValue("TACHI_PRIVATE_KEY");
  const swapper = (envValue("SWAPPER") || agentAddressFromEnv()) as Hex | undefined;
  const lndUrl = envValue("LND_REST_URL");
  const lndMacaroon = envValue("LND_MACAROON");
  return new VtxoEvm({
    issuer: lndUrl && lndMacaroon ? new LndIssuer(lndUrl, lndMacaroon) : undefined,
    tachiKey: tachi ? keyFromHex(tachi) : undefined,
    uniswapApiKey: envValue("UNISWAP_API_KEY"),
    swapper: swapper && isAddress(swapper) ? swapper : undefined,
  });
}
