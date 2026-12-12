// Demo dataset for Scout. Every pool, token and address here is invented
// sample data (addresses start with "Demo") so the agent can be run and
// demoed without a CoinGecko API key. The UI labels this mode clearly and
// every memo produced from it carries a demo-data notice.

const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();

function pool(name, symbol, dex, price, liquidity, volume, change, ageH, buys, sells, fdv) {
  return {
    name,
    poolAddress: `DemoPool${symbol}${dex.replace(/[^A-Za-z]/g, "")}1111111111111111111`.slice(0, 44),
    baseSymbol: symbol,
    baseTokenAddress: `DemoToken${symbol}111111111111111111111111111111`.slice(0, 44),
    baseTokenName: name.split("/")[0].trim(),
    dex,
    priceUsd: price,
    liquidityUsd: liquidity,
    volume24hUsd: volume,
    volume1hUsd: volume / 18,
    change24hPct: change,
    change1hPct: change / 6,
    fdvUsd: fdv,
    marketCapUsd: fdv,
    buys24h: buys,
    sells24h: sells,
    traders24h: Math.round((buys + sells) * 0.42),
    txns24h: buys + sells,
    turnover: liquidity ? volume / liquidity : null,
    createdAt: hoursAgo(ageH),
    ageHours: ageH,
  };
}

export const demoNewPools = () => [
  pool("SCOUT / SOL", "SCOUT", "Raydium", 0.0042, 48200, 39100, 64.5, 5.5, 812, 640, 4200000),
  pool("PINE / SOL", "PINE", "Orca", 0.0011, 21900, 8400, 18.2, 11, 233, 201, 1100000),
  pool("ORBIT / USDC", "ORBIT", "Meteora", 0.087, 96400, 51200, -6.4, 20, 402, 455, 8700000),
  pool("DUST / SOL", "DUST", "Pump.fun", 0.000003, 640, 210, -38.0, 0.4, 41, 58, 3000),
  pool("MIST / SOL", "MIST", "Pump.fun", 0.000021, 1850, 3900, 112.0, 1.2, 310, 188, 21000),
  pool("HARBOR / SOL", "HARBOR", "Raydium", 0.013, 12400, 2600, 3.1, 30, 88, 79, 1300000),
  pool("QUILL / SOL", "QUILL", "Orca", 0.0026, 7300, 910, -12.8, 44, 54, 71, 260000),
  pool("EMBER / SOL", "EMBER", "Meteora", 0.00048, 31500, 17800, 27.9, 8, 356, 290, 480000),
];

export const demoTrendingPools = () => [
  pool("SCOUT / SOL", "SCOUT", "Raydium", 0.0042, 48200, 39100, 64.5, 5.5, 812, 640, 4200000),
  pool("ORBIT / USDC", "ORBIT", "Meteora", 0.087, 96400, 51200, -6.4, 20, 402, 455, 8700000),
  pool("EMBER / SOL", "EMBER", "Meteora", 0.00048, 31500, 17800, 27.9, 8, 356, 290, 480000),
  pool("MIST / SOL", "MIST", "Pump.fun", 0.000021, 1850, 3900, 112.0, 1.2, 310, 188, 21000),
  pool("PINE / SOL", "PINE", "Orca", 0.0011, 21900, 8400, 18.2, 11, 233, 201, 1100000),
];

export const demoLongTailPools = () => [
  ...demoTrendingPools(),
  pool("HARBOR / SOL", "HARBOR", "Raydium", 0.013, 12400, 2600, 3.1, 30, 88, 79, 1300000),
  pool("QUILL / SOL", "QUILL", "Orca", 0.0026, 7300, 910, -12.8, 44, 54, 71, 260000),
  pool("FABLE / SOL", "FABLE", "Raydium", 0.0055, 58100, 1900, -21.4, 720, 61, 96, 5500000),
  pool("STATIC / USDC", "STATIC", "Orca", 0.11, 210000, 3400, -2.2, 2400, 120, 131, 11000000),
  pool("BLOOM / SOL", "BLOOM", "Meteora", 0.0009, 26800, 640, -9.7, 1500, 33, 52, 900000),
];

const demoTokens = {
  SCOUT: { name: "Scout Demo Token", symbol: "SCOUT", priceUsd: 0.0042, volume24hUsd: 44800, fdvUsd: 4200000, marketCapUsd: 4200000, totalReserveUsd: 61100 },
  ORBIT: { name: "Orbit Demo Token", symbol: "ORBIT", priceUsd: 0.087, volume24hUsd: 51200, fdvUsd: 8700000, marketCapUsd: 8700000, totalReserveUsd: 96400 },
  PINE: { name: "Pine Demo Token", symbol: "PINE", priceUsd: 0.0011, volume24hUsd: 8400, fdvUsd: 1100000, marketCapUsd: 1100000, totalReserveUsd: 21900 },
  MIST: { name: "Mist Demo Token", symbol: "MIST", priceUsd: 0.000021, volume24hUsd: 3900, fdvUsd: 21000, marketCapUsd: 21000, totalReserveUsd: 1850 },
};

export function demoSearchPools(query) {
  const q = String(query ?? "").toUpperCase();
  return demoLongTailPools().filter(
    (p) => p.baseSymbol === q || p.name.toUpperCase().includes(q),
  );
}

export function demoToken(symbolOrAddress) {
  let key = String(symbolOrAddress ?? "").toUpperCase();
  const demoAddr = key.match(/^DEMOTOKEN([A-Z]+)1/);
  if (demoAddr) key = demoAddr[1];
  const token = demoTokens[key];
  if (token) {
    return {
      ...token,
      address: `DemoToken${key}111111111111111111111111111111`.slice(0, 44),
      coingeckoCoinId: null,
    };
  }
  const found = demoLongTailPools().find((p) => p.baseTokenAddress === symbolOrAddress);
  if (!found) return null;
  return {
    name: found.baseTokenName,
    symbol: found.baseSymbol,
    address: found.baseTokenAddress,
    priceUsd: found.priceUsd,
    volume24hUsd: found.volume24hUsd,
    fdvUsd: found.fdvUsd,
    marketCapUsd: found.marketCapUsd,
    totalReserveUsd: found.liquidityUsd,
    coingeckoCoinId: null,
  };
}

export function demoTokenPools(symbolOrAddress) {
  const token = demoToken(symbolOrAddress);
  if (!token) return [];
  const main = demoLongTailPools().filter((p) => p.baseSymbol === token.symbol);
  if (token.symbol !== "SCOUT") return main;
  // SCOUT gets a second, smaller pool so concentration math is visible.
  return [
    ...main,
    pool("SCOUT / USDC", "SCOUT", "Orca", 0.00418, 12900, 5700, 61.0, 5.2, 140, 121, 4200000),
  ];
}
