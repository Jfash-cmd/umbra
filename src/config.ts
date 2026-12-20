export interface NetworkConfig {
  name: string;
  chainId: number;
  /** HTTPS JSON-RPC endpoints, tried in order. All are reached through the mixnet. */
  rpcUrls: string[];
  /** MegaFuel paymaster (public policies, no API key). */
  paymasterUrl: string;
  /** MegaFuel private-policy endpoint; {apiKey} is replaced at runtime. */
  privatePaymasterUrl: string;
  explorer: string;
  nativeSymbol: string;
}

export const NETWORKS: Record<string, NetworkConfig> = {
  'bsc-testnet': {
    name: 'BNB Smart Chain Testnet',
    chainId: 97,
    rpcUrls: [
      'https://bsc-testnet-rpc.publicnode.com',
      'https://bsc-testnet.bnbchain.org',
      'https://bsc-testnet-dataseed.bnbchain.org',
    ],
    paymasterUrl: 'https://bsc-megafuel-testnet.nodereal.io/97',
    privatePaymasterUrl: 'https://open-platform-ap.nodereal.io/{apiKey}/megafuel-testnet/97',
    explorer: 'https://testnet.bscscan.com',
    nativeSymbol: 'tBNB',
  },
  bsc: {
    name: 'BNB Smart Chain',
    chainId: 56,
    rpcUrls: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed1.defibit.io'],
    paymasterUrl: 'https://bsc-megafuel.nodereal.io/56',
    privatePaymasterUrl: 'https://open-platform-ap.nodereal.io/{apiKey}/megafuel/56',
    explorer: 'https://bscscan.com',
    nativeSymbol: 'BNB',
  },
};

/** SPACE ID (.bnb) lives on BSC mainnet; names are read there even when sending on testnet. */
export const SPACE_ID = {
  rpcNetwork: 'bsc',
  registry: '0x08CEd32a7f3eeC915Ba84415e9C07a7286977956' as `0x${string}`,
};

export const PRICE_URL = 'https://api.coingecko.com/api/v3/simple/price?ids=binancecoin&vs_currencies=usd';

/**
 * Identities each get their own tunnel and exit. Splitting them means the
 * server that sees "wallet X checked its balance" cannot tell that the same
 * client also broadcast transaction Y, or later watched for its receipt.
 */
export const IDENTITY = {
  wallet: (addr: string) => `wallet:${addr.toLowerCase()}`,
  broadcast: 'broadcast',
  observer: 'observer',
  public: 'public',
  proxy: 'rpc-proxy',
} as const;
