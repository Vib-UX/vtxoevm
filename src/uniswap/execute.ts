import { createWalletClient, http, isAddress, type Hex } from "viem";
import { baseSepolia } from "viem/chains";
import { BASE_SEPOLIA } from "../constants.ts";
import { HttpError } from "../service.ts";
import { NATIVE_ETH, quoteExactInput, swapCall } from "./quote.ts";
import { agentAccount, BASE_SEPOLIA_RPC, baseSepoliaClient, readEnvValue } from "./wallet.ts";

export const DEMO_TRADE_WEI = 1_000_000_000_000_000n;

type PermitData = {
  domain: { name?: string; version?: string; chainId?: number | string; verifyingContract?: Hex };
  types: Record<string, unknown>;
  values: Record<string, unknown>;
};

type SwapTx = {
  to?: Hex;
  data?: Hex;
  value?: string;
  gasLimit?: string;
};

/** Swaps native ETH from the agent wallet through the Uniswap Trade API. */
export async function tradeEthFor(tokenOut: Hex, amount = DEMO_TRADE_WEI): Promise<{
  hash: Hex;
  url: string;
  status: "success" | "reverted";
  routing: string;
  amount: string;
  tokenOut: Hex;
}> {
  if (!isAddress(tokenOut) || tokenOut.toLowerCase() === NATIVE_ETH) {
    throw new HttpError(400, "tokenOut must be an ERC-20 address");
  }
  const apiKey = readEnvValue("UNISWAP_API_KEY");
  if (!apiKey) throw new HttpError(400, "UNISWAP_API_KEY is not set");
  const account = agentAccount();
  const publicClient = baseSepoliaClient();
  const balance = await publicClient.getBalance({ address: account.address });
  const gasReserve = 2_000_000_000_000_000n;
  if (balance < amount + gasReserve) {
    throw new HttpError(400, `agent wallet has ${balance} wei and this trade needs ${amount + gasReserve}`);
  }
  const quoted = await quoteExactInput({
    apiKey,
    swapper: account.address,
    tokenIn: NATIVE_ETH,
    tokenOut,
    amount,
    chainId: BASE_SEPOLIA.chainId,
  });
  const routing = String(quoted.routing ?? "");
  if (!["CLASSIC", "WRAP", "UNWRAP", "BRIDGE"].includes(routing)) {
    throw new HttpError(400, `route ${routing || "unknown"} cannot be broadcast from this wallet`);
  }
  const signature = quoted.permitData ? await signPermit(account, quoted.permitData) : undefined;
  const swap = await swapCall(apiKey, quoted, signature);
  const tx = swap.swap as SwapTx;
  if (!tx?.to || !tx.data || tx.data === "0x") throw new HttpError(502, "Uniswap returned empty swap data");
  const wallet = createWalletClient({ account, chain: baseSepolia, transport: http(BASE_SEPOLIA_RPC) });
  const hash = await wallet.sendTransaction({
    to: tx.to,
    data: tx.data,
    value: BigInt(tx.value ?? 0),
    gas: tx.gasLimit ? BigInt(tx.gasLimit) : undefined,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  return {
    hash,
    url: `https://sepolia.basescan.org/tx/${hash}`,
    status: receipt.status === "success" ? "success" : "reverted",
    routing,
    amount: amount.toString(),
    tokenOut,
  };
}

async function signPermit(account: ReturnType<typeof agentAccount>, permitData: unknown): Promise<Hex> {
  const permit = permitData as PermitData;
  const types = { ...permit.types };
  delete types.EIP712Domain;
  const primaryType = Object.keys(types).find((name) => name !== "PermitDetails") ?? "PermitSingle";
  return account.signTypedData({
    domain: {
      name: permit.domain.name,
      version: permit.domain.version,
      chainId: permit.domain.chainId === undefined ? undefined : Number(permit.domain.chainId),
      verifyingContract: permit.domain.verifyingContract,
    },
    types: types as never,
    primaryType,
    message: permit.values as never,
  });
}
