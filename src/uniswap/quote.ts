import { TRADE_API, UNIVERSAL_ROUTER_EXECUTE, type ActionParts } from "../constants.ts";
import type { Hex } from "viem";

export type QuoteRequest = {
  apiKey: string;
  swapper: Hex;
  amount: bigint;
  parts: ActionParts;
};

const AGENT_HEADER = JSON.stringify({
  decision_origin: "autonomous",
  integration_name: "vtxoevm",
  version: "0.1.0",
});

export function assertSwapAmount(amount: bigint, maxAmount: bigint): void {
  if (amount <= 0n) throw new Error("swap amount is zero");
  if (amount > maxAmount) throw new Error(`swap amount ${amount} is over the mandate max ${maxAmount}`);
}

function headers(apiKey: string): HeadersInit {
  return {
    "x-api-key": apiKey,
    "content-type": "application/json",
    accept: "application/json",
    "x-universal-router-version": "2.1.2",
    "x-agent-info": AGENT_HEADER,
  };
}

export const NATIVE_ETH = "0x0000000000000000000000000000000000000000" as Hex;

export async function quoteExactInput(
  args: { apiKey: string; swapper: Hex; tokenIn: Hex; tokenOut: Hex; amount: bigint; chainId?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  const chainId = args.chainId ?? 84532;
  const response = await fetchImpl(`${TRADE_API}/quote`, {
    method: "POST",
    headers: headers(args.apiKey),
    body: JSON.stringify({
      type: "EXACT_INPUT",
      tokenIn: args.tokenIn,
      tokenOut: args.tokenOut,
      tokenInChainId: chainId,
      tokenOutChainId: chainId,
      amount: args.amount.toString(),
      swapper: args.swapper,
      slippageTolerance: 0.5,
    }),
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (!response.ok) throw new Error(`Uniswap quote failed: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

export async function quoteSwap(request: QuoteRequest, fetchImpl: typeof fetch = fetch): Promise<Record<string, unknown>> {
  assertSwapAmount(request.amount, request.parts.maxAmount);
  const response = await fetchImpl(`${TRADE_API}/quote`, {
    method: "POST",
    headers: headers(request.apiKey),
    body: JSON.stringify({
      type: "EXACT_INPUT",
      tokenIn: request.parts.tokenIn,
      tokenOut: request.parts.tokenOut,
      tokenInChainId: 84532,
      tokenOutChainId: 84532,
      amount: request.amount.toString(),
      swapper: request.swapper,
      slippageTolerance: 0.5,
    }),
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (!response.ok) throw new Error(`Uniswap quote failed: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

const SWAP_ROUTES = new Set(["CLASSIC", "WRAP", "UNWRAP", "BRIDGE"]);

/** Turns a CLASSIC quote into unsigned router calldata. Permit2 must already be signed when the quote asked for it. */
export async function swapCall(
  apiKey: string,
  quoteBody: Record<string, unknown>,
  signature?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  const routing = String(quoteBody.routing ?? "");
  if (!SWAP_ROUTES.has(routing)) {
    throw new Error(`route ${routing || "unknown"} is not a single swap`);
  }
  const payload: Record<string, unknown> = { quote: quoteBody.quote };
  if (quoteBody.permitData) {
    if (!signature) throw new Error("this quote needs a Permit2 signature from the swapper");
    payload.signature = signature;
    payload.permitData = quoteBody.permitData;
  }
  const response = await fetchImpl(`${TRADE_API}/swap`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify(payload),
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (!response.ok) throw new Error(`Uniswap swap failed: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

export function routerDataFromSwap(swapBody: Record<string, unknown>): Hex | undefined {
  const swap = swapBody.swap;
  if (!swap || typeof swap !== "object" || !("data" in swap)) return undefined;
  const data = String((swap as { data?: string }).data ?? "");
  if (!data.startsWith(UNIVERSAL_ROUTER_EXECUTE)) return undefined;
  return data as Hex;
}
