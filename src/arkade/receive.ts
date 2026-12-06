import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { configureEventSource, MnemonicIdentity, Wallet } from "@arkade-os/sdk";
import { SQLiteContractRepository, SQLiteWalletRepository } from "@arkade-os/sdk/repositories/sqlite";
import { createSwapClient } from "@arkade-os/swap";
import { createNodeSqlExecutor, swapDatabasePath } from "@arkade-os/swap/node";
import { SQLiteAssetSwapRepository } from "@arkade-os/swap/repositories/sqlite";
import { EventSource } from "eventsource";
import { HttpError } from "../service.ts";
import { projectRoot } from "../root.ts";
import lightningCard from "./beta-solver.card.json" with { type: "json" };

export type LightningDeposit = {
  id: string;
  bolt11: string;
  sats: string;
  status: "waiting" | "claimed" | "lapsed";
  balance?: string;
};

type Session = {
  client: {
    onUpdate: (listener: (update: { swap: { id: string }; outcome: unknown }) => void) => void;
    receive: (options: { via: "lightning"; amount: bigint }) => Promise<{ id: string; artifact: { bolt11: string } }>;
    pay: (destination: string, options?: { amount?: bigint }) => Promise<{ kind: string; txid?: string }>;
  };
  wallet: {
    getBalance: () => Promise<{ available: number; total: number }>;
    getAddress: () => Promise<string>;
    dustAmount: bigint;
  };
  view: LightningDeposit;
};

let session: Session | null = null;
let sessionPromise: Promise<Session> | null = null;
let opening: Promise<LightningDeposit> | null = null;

export async function arkadeBalance(): Promise<{ address: string; sats: string; available: string }> {
  const current = await ensureSession();
  const [address, balance] = await Promise.all([current.wallet.getAddress(), current.wallet.getBalance()]);
  return {
    address,
    sats: String(balance.total),
    available: String(balance.available),
  };
}

export type TachiRequestedPayment = {
  requestedBy: "Tachi";
  note: string;
  from: string;
  to: string;
  sats: string;
  txid: string;
  url: string;
};

/** Sends sats from the Arkade wallet to its own address. The request is recorded as Tachi's. */
export async function payRequestedByTachi(): Promise<TachiRequestedPayment> {
  const current = await ensureSession();
  const address = await current.wallet.getAddress();
  const balance = await current.wallet.getBalance();
  const dust = current.wallet.dustAmount;
  const available = BigInt(balance.available);
  if (available <= dust * 2n) {
    throw new HttpError(400, `Arkade wallet has ${available} sats. A self payment needs more than ${dust * 2n}.`);
  }
  const paid = await current.client.pay(address, { amount: dust });
  if (!paid.txid) throw new HttpError(502, "Arkade accepted the payment without a transaction id");
  return {
    requestedBy: "Tachi",
    note: "Tachi requested a VTXO payment via Lightning 402",
    from: address,
    to: address,
    sats: dust.toString(),
    txid: paid.txid,
    url: `https://explorer.arkade.sh/tx/${paid.txid}`,
  };
}

export function lightningDepositStatus(): LightningDeposit | null {
  return session?.view ?? null;
}

export function openLightningDeposit(sats: bigint): Promise<LightningDeposit> {
  if (session?.view.status === "waiting") return Promise.resolve(session.view);
  if (opening) return opening;
  opening = startDeposit(sats).finally(() => {
    opening = null;
  });
  return opening;
}

async function startDeposit(sats: bigint): Promise<LightningDeposit> {
  if (sats < 335n || sats > 200_000n) {
    throw new HttpError(400, "Deposit amount must be between 335 and 200000 sats");
  }
  const current = await ensureSession();
  const request = await current.client.receive({ via: "lightning", amount: sats });
  current.view = {
    id: request.id,
    bolt11: request.artifact.bolt11,
    sats: sats.toString(),
    status: "waiting",
  };
  return current.view;
}

function ensureSession(): Promise<Session> {
  if (session) return Promise.resolve(session);
  sessionPromise ??= openSession().finally(() => {
    sessionPromise = null;
  });
  return sessionPromise;
}

async function openSession(): Promise<Session> {
  const mnemonic = readMnemonic();
  configureEventSource((url: string) => new EventSource(url));
  const dir = process.env.VERCEL ? "/tmp/vtxoevm" : join(projectRoot(), "data");
  mkdirSync(dir, { recursive: true });
  const walletDb = createNodeSqlExecutor(join(dir, "wallet.sqlite"));
  const swapDb = createNodeSqlExecutor(swapDatabasePath("bitcoin"));
  const wallet = await Wallet.create({
    identity: MnemonicIdentity.fromMnemonic(mnemonic),
    storage: {
      walletRepository: new SQLiteWalletRepository(walletDb),
      contractRepository: new SQLiteContractRepository(walletDb),
    },
  });
  const client = createSwapClient({
    wallet,
    repository: new SQLiteAssetSwapRepository(swapDb),
    discovery: { localCards: [{ card: lightningCard, network: "bitcoin" }] },
  });
  await client.ready;
  const created: Session = {
    client,
    wallet,
    view: { id: "", bolt11: "", sats: "0", status: "lapsed" },
  };
  client.onUpdate(({ swap, outcome }) => {
    if (swap.id !== created.view.id) return;
    const name = outcomeName(outcome);
    if (name !== "claimed" && name !== "lapsed") return;
    created.view = { ...created.view, status: name };
    if (name === "claimed") {
      void wallet.getBalance().then((balance) => {
        created.view = { ...created.view, balance: String(balance.total) };
      });
    }
  });
  session = created;
  return created;
}

function readMnemonic(): string {
  let mnemonic = process.env.ARKADE_MNEMONIC?.trim() ?? "";
  if (mnemonic.startsWith('"') && mnemonic.endsWith('"')) mnemonic = mnemonic.slice(1, -1);
  if (!mnemonic) throw new HttpError(400, "ARKADE_MNEMONIC is not set");
  return mnemonic;
}

function outcomeName(outcome: unknown): string | undefined {
  if (typeof outcome === "string") return outcome;
  if (!outcome || typeof outcome !== "object") return undefined;
  if ("status" in outcome && typeof outcome.status === "string") return outcome.status;
  if ("kind" in outcome && typeof outcome.kind === "string") return outcome.kind;
  if ("name" in outcome && typeof outcome.name === "string") return outcome.name;
  return undefined;
}
