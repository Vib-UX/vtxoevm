import { createReadStream, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { isAddress, type Hex } from "viem";
import { BASE_SEPOLIA, BASE_SEPOLIA_TOKENS } from "./constants.ts";
import { projectRoot } from "./root.ts";
import { arkadeBalance, lightningDepositStatus, openLightningDeposit, payRequestedByTachi } from "./arkade/receive.ts";
import { recentTradeSwaps } from "./uniswap/recent.ts";
import { tradeEthFor } from "./uniswap/execute.ts";
import { agentWallet } from "./uniswap/wallet.ts";
import { HttpError, serviceFromEnv, type VtxoEvm } from "./service.ts";

loadEnv();
if (process.env.VERCEL) process.env.XDG_CONFIG_HOME ??= "/tmp/vtxoevm";

const app = serviceFromEnv();
const port = Number(process.env.PORT ?? 8787);
const demo = process.env.VTXOEVM_DEMO === "1";
const assets: Record<string, string> = {
  "/logo.svg": "image/svg+xml",
  "/logo.jpg": "image/jpeg",
  "/banner.svg": "image/svg+xml",
};

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function bigintField(body: Record<string, unknown>, name: string): bigint {
  const value = body[name];
  if (typeof value !== "string" && typeof value !== "number") throw new HttpError(400, `${name} is required`);
  return BigInt(value);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    if (request.method === "GET" && url.pathname === "/") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      createReadStream(join(projectRoot(), "public", "index.html")).pipe(response);
      return;
    }
    const asset = assets[url.pathname];
    if (request.method === "GET" && asset) {
      response.writeHead(200, { "content-type": asset, "cache-control": "no-cache" });
      createReadStream(join(projectRoot(), "public", url.pathname.slice(1))).pipe(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/v1/agent-wallet") {
      send(response, 200, await agentWallet());
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/uniswap/trade") {
      const body = await readJson(request);
      const tokenOut = addressField(body.tokenOut, BASE_SEPOLIA.usdc);
      const amount = body.amount === undefined ? undefined : bigintField(body, "amount");
      send(response, 200, await tradeEthFor(tokenOut, amount));
      return;
    }
    if (request.method === "GET" && url.pathname === "/v1/uniswap/recent") {
      send(response, 200, { swaps: await recentTradeSwaps() });
      return;
    }
    if (request.method === "GET" && url.pathname === "/v1/tokens") {
      send(response, 200, BASE_SEPOLIA_TOKENS);
      return;
    }
    if (request.method === "GET" && url.pathname === "/v1/health") {
      send(response, 200, { name: "VtxoEVM", description: "Deploying agents on EVM using VTXO", demo });
      return;
    }
    if (request.method === "GET" && url.pathname === "/v1/arkade") {
      send(response, 200, await arkadeWallet());
      return;
    }
    if (request.method === "GET" && url.pathname === "/v1/arkade/deposit") {
      send(response, 200, lightningDepositStatus() ?? { status: "idle" });
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/arkade/tachi-payment") {
      send(response, 200, await payRequestedByTachi());
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/arkade/deposit") {
      const body = await readJson(request);
      send(response, 200, await openLightningDeposit(bigintField(body, "sats")));
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/agents") {
      const body = await readJson(request);
      const challenge = await app.requestDeploy({
        capSats: bigintField(body, "capSats"),
        maxAmount: bigintField(body, "maxAmount"),
        tokenIn: addressField(body.tokenIn, BASE_SEPOLIA.usdc),
        tokenOut: addressField(body.tokenOut, BASE_SEPOLIA.weth),
        router: addressField(body.router, BASE_SEPOLIA.router),
      });
      send(response, 402, challenge);
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/agents/redeem") {
      const record = await app.redeem(request.headers.authorization);
      send(response, 200, record);
      return;
    }
    const pay = url.pathname.match(/^\/v1\/agents\/([0-9a-f]{64})\/demo-pay$/);
    if (request.method === "POST" && pay) {
      if (!demo) throw new HttpError(404, "demo payer is off");
      send(response, 200, { preimage: app.demoPreimage(pay[1]) });
      return;
    }
    const one = url.pathname.match(/^\/v1\/agents\/([0-9a-f]{64})$/);
    if (request.method === "GET" && one) {
      send(response, 200, app.get(one[1]));
      return;
    }
    const deploy = url.pathname.match(/^\/v1\/agents\/([0-9a-f]{64})\/deploy$/);
    if (request.method === "POST" && deploy) {
      send(response, 200, tachiLinks(await app.deployAfterPayment(deploy[1])));
      return;
    }
    const spend = url.pathname.match(/^\/v1\/agents\/([0-9a-f]{64})\/spend$/);
    if (request.method === "POST" && spend) {
      const body = await readJson(request);
      const preview = app.previewSpend(spend[1], bigintField(body, "sats"));
      send(response, preview.decision === "allow" ? 200 : 400, preview);
      return;
    }
    const swap = url.pathname.match(/^\/v1\/agents\/([0-9a-f]{64})\/swap$/);
    if (request.method === "POST" && swap) {
      const body = await readJson(request);
      const result = await app.swap(swap[1], bigintField(body, "amount"), typeof body.signature === "string" ? body.signature : undefined);
      send(response, result.decision === "allow" ? 200 : 400, result);
      return;
    }
    send(response, 404, { error: "not found" });
  } catch (error) {
    if (error instanceof HttpError) send(response, error.status, { error: error.message });
    else send(response, 500, { error: error instanceof Error ? error.message : "error" });
  }
});

function tachiLinks(record: { contractAddress?: string; txHash?: string }): Record<string, unknown> {
  const txHash = record.txHash?.replace(/^0x/, "");
  return {
    ...record,
    contractUrl: record.contractAddress ? `https://signet.tachibtcscan.com/address/${record.contractAddress}` : undefined,
    txUrl: txHash ? `https://signet.tachibtcscan.com/tx/${txHash}` : undefined,
  };
}

async function arkadeWallet(): Promise<Record<string, unknown>> {
  const vtxo = process.env.ARKADE_VTXO ?? "";
  if (!process.env.ARKADE_MNEMONIC && !process.env.ARKADE_ADDRESS) return { attached: false };
  const live = await arkadeBalance();
  return {
    attached: true,
    address: live.address,
    sats: live.sats,
    available: live.available,
    vtxo,
    addressUrl: `https://explorer.arkade.sh/address/${live.address}`,
    depositUrl: vtxo ? `https://explorer.arkade.sh/tx/${vtxo}` : live.address && `https://explorer.arkade.sh/address/${live.address}`,
  };
}

function addressField(value: unknown, fallback: Hex): Hex {
  const address = (typeof value === "string" && value ? value : fallback) as Hex;
  if (!isAddress(address)) throw new HttpError(400, `invalid address ${address}`);
  return address;
}

server.listen(port, () => {
  console.log(`VtxoEVM listening on http://127.0.0.1:${port}`);
});

function loadEnv(): void {
  try {
    const text = readFileSync(join(projectRoot(), ".env"), "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq);
      if (process.env[key] === undefined) process.env[key] = trimmed.slice(eq + 1);
    }
  } catch {
    // No .env file. The process environment is enough.
  }
}

export type { VtxoEvm };
