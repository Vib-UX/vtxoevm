import { createPublicClient, http, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

export const BASE_SEPOLIA_RPC = "https://sepolia.base.org";

export function readEnvValue(name: string): string {
  let value = process.env[name]?.trim() ?? "";
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
  return value;
}

export function agentAccount(): PrivateKeyAccount {
  const raw = readEnvValue("AGENT_WALLET_KEY");
  const key = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("AGENT_WALLET_KEY must be 32 bytes hex");
  return privateKeyToAccount(key);
}

export function baseSepoliaClient() {
  return createPublicClient({ chain: baseSepolia, transport: http(BASE_SEPOLIA_RPC) });
}

export async function agentWallet(): Promise<{ address: Hex; eth: string; wei: string; url: string }> {
  const account = agentAccount();
  const wei = await baseSepoliaClient().getBalance({ address: account.address });
  return {
    address: account.address,
    wei: wei.toString(),
    eth: formatEth(wei),
    url: `https://sepolia.basescan.org/address/${account.address}`,
  };
}

export function formatEth(wei: bigint): string {
  const whole = wei / 1_000_000_000_000_000_000n;
  const frac = wei % 1_000_000_000_000_000_000n;
  const digits = frac.toString().padStart(18, "0").slice(0, 4).replace(/0+$/, "");
  return digits ? `${whole}.${digits}` : whole.toString();
}
