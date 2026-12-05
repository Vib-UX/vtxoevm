import { encodeAbiParameters, keccak256, type Hex } from "viem";

/** Known Base Sepolia tokens. Add a pair here and both dropdowns pick it up. */
export const BASE_SEPOLIA_TOKENS = [
  { symbol: "USDC", address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" },
  { symbol: "WETH", address: "0x4200000000000000000000000000000000000006" },
] as const;

/** Base Sepolia, the chain both the Trade API and Bloxchain deploy on. */
export const BASE_SEPOLIA = {
  chainId: 84532,
  router: "0x8702463e73f74d0b6765aBceb314Ef07aCb92650",
  usdc: BASE_SEPOLIA_TOKENS[0].address,
  weth: BASE_SEPOLIA_TOKENS[1].address,
} as const;

export const TRADE_API = "https://trade-api.gateway.uniswap.org/v1";
export const TACHI_SIGNET = "https://rpc-signet.tachibtc.com";
export const DEPLOY_INVOICE_SATS = 1000n;
export const UNIVERSAL_ROUTER_EXECUTE = "0x3593564c";

export type ActionParts = {
  router: Hex;
  tokenIn: Hex;
  tokenOut: Hex;
  maxAmount: bigint;
  capSats: bigint;
};

/** Same bytes as `keccak256(abi.encode(router, tokenIn, tokenOut, maxAmount, capSats))`. */
export function actionHash(parts: ActionParts): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      [parts.router, parts.tokenIn, parts.tokenOut, parts.maxAmount, parts.capSats],
    ),
  );
}
