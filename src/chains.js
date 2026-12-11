// Public RPC presets. Defaults are the chains a hunter actually checks;
// --rpc overrides any of them. These are public endpoints — if one is
// slow or down, pass --rpc with a private endpoint instead.

export const CHAINS = {
  bsc: {
    name: 'BNB Smart Chain',
    chainId: 56,
    rpc: 'https://bsc-dataseed.binance.org/',
    explorer: 'https://bscscan.com/address/',
  },
  ethereum: {
    name: 'Ethereum',
    chainId: 1,
    rpc: 'https://ethereum.publicnode.com',
    explorer: 'https://etherscan.io/address/',
  },
  base: {
    name: 'Base',
    chainId: 8453,
    rpc: 'https://mainnet.base.org',
    explorer: 'https://basescan.org/address/',
  },
  arbitrum: {
    name: 'Arbitrum One',
    chainId: 42161,
    rpc: 'https://arb1.arbitrum.io/rpc',
    explorer: 'https://arbiscan.io/address/',
  },
  optimism: {
    name: 'Optimism',
    chainId: 10,
    rpc: 'https://mainnet.optimism.io',
    explorer: 'https://optimistic.etherscan.io/address/',
  },
  polygon: {
    name: 'Polygon',
    chainId: 137,
    rpc: 'https://polygon-rpc.com',
    explorer: 'https://polygonscan.com/address/',
  },
};

export function resolveChain(name, rpcOverride) {
  const key = (name || 'bsc').toLowerCase();
  const preset = CHAINS[key];
  if (!preset && !rpcOverride) {
    throw new Error(`unknown chain "${name}" — known: ${Object.keys(CHAINS).join(', ')} (or pass --rpc)`);
  }
  return {
    key: preset ? key : 'custom',
    name: preset ? preset.name : 'Custom RPC',
    chainId: preset ? preset.chainId : null,
    rpc: rpcOverride || (preset && preset.rpc),
    explorer: preset ? preset.explorer : null,
  };
}
