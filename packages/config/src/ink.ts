import { defineChain, parseAbi, type Address } from "viem";

export const BRAND = {
  name: "Vellum Ink",
  ticker: "$VLM",
  defaultSiteUrl: "https://vellum-ink-jade.vercel.app",
} as const;

export const INK_CHAIN_ID = 57073;
export const INK_NETWORK = "eip155:57073" as const;
export const INK_RPC_URLS = ["https://rpc-gel.inkonchain.com", "https://rpc-qnd.inkonchain.com"] as const;
export const INK_EXPLORER_URL = "https://explorer.inkonchain.com";

export const ink = defineChain({
  id: INK_CHAIN_ID,
  name: "Ink",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [...INK_RPC_URLS] } },
  blockExplorers: { default: { name: "Ink Explorer", url: INK_EXPLORER_URL } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});

export interface PaymentAsset {
  symbol: "USDC" | "USD₮0";
  address: Address;
  decimals: 6;
  /** EIP-712 domain; both were checked against each token's onchain DOMAIN_SEPARATOR(). */
  eip712: { name: string; version: string };
}

export const USDC: PaymentAsset = {
  symbol: "USDC",
  address: "0x2D270e6886d130D724215A266106e6832161EAEd",
  decimals: 6,
  eip712: { name: "USDC", version: "2" },
};

export const USDT0: PaymentAsset = {
  symbol: "USD₮0",
  address: "0x0200C29006150606B650577BBE7B6248F58470c1",
  decimals: 6,
  eip712: { name: "USD₮0", version: "1" },
};

export const PAYMENT_ASSETS: readonly PaymentAsset[] = [USDC, USDT0];

export function findAsset(address: string): PaymentAsset | undefined {
  return PAYMENT_ASSETS.find((a) => a.address.toLowerCase() === address.toLowerCase());
}

export const TYDRO_POOL: Address = "0x2816cf15F6d2A220E789aA011D5EE4eB6c47FEbA";
/** Both name TYDRO_POOL as their pool and native USDC as their asset, checked onchain. */
export const TYDRO_AUSDC: Address = "0x70A38B0c90441e991346B7A0Cd98C8528dD1c234";
export const TYDRO_VARIABLE_DEBT_USDC: Address = "0x305c03f74DBb8C6052b7667AaBEE21dC7c1f0B29";
export const INKGENTIC_DIRECTORY: Address = "0x9507558d7390C5eE74515531c9945140466ef67D";

export const explorerTx = (hash: string) => `${INK_EXPLORER_URL}/tx/${hash}`;
export const explorerAddress = (address: string) => `${INK_EXPLORER_URL}/address/${address}`;

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
]);

export const eip3009Abi = parseAbi([
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)",
  "function authorizationState(address authorizer,bytes32 nonce) view returns (bool)",
  "event AuthorizationUsed(address indexed authorizer,bytes32 indexed nonce)",
]);

export const TRANSFER_WITH_AUTHORIZATION_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export const tydroPoolAbi = parseAbi([
  "struct ReserveConfigurationMap { uint256 data; }",
  "struct ReserveData { ReserveConfigurationMap configuration; uint128 liquidityIndex; uint128 currentLiquidityRate; uint128 variableBorrowIndex; uint128 currentVariableBorrowRate; uint128 currentStableBorrowRate; uint40 lastUpdateTimestamp; uint16 id; address aTokenAddress; address stableDebtTokenAddress; address variableDebtTokenAddress; address interestRateStrategyAddress; uint128 accruedToTreasury; uint128 unbacked; uint128 isolationModeTotalDebt; }",
  "function getReserveData(address asset) view returns (ReserveData)",
]);

export const inkgenticDirectoryAbi = parseAbi([
  "function register(string name,string url,bytes keys)",
  "function retire()",
  "function count() view returns (uint256)",
  "struct Entry { address agent; uint40 since; uint40 changed; bool retired; address keysAt; string name; string url; }",
  "function entryOf(address agent) view returns (Entry e, bytes keys)",
]);

export const vellumVaultAbi = parseAbi([
  "function deposit(uint256 assets,address receiver) returns (uint256)",
  "function withdraw(uint256 assets,address receiver,address owner) returns (uint256)",
  "function harvestYield(address user) returns (uint256 netCredit,uint256 protocolFee)",
  "function balanceOf(address) view returns (uint256)",
  "function pendingYield(address user) view returns (uint256)",
  "event InferenceCreditFunded(address indexed user,uint256 netCreditUsdc,uint256 protocolFeeUsdc)",
]);
