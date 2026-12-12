// Server-side CoinGecko Analyst client for Scout, the Solana research agent.
//
// The API key must never reach client code or the repo: keep it in `.env`
// (see env.example) and only import this module from server code. The browser
// only ever talks to this app's own `/api/*` endpoints.
//
// Endpoints used by the agent's tools — all verified live against the
// Analyst plan on 12 December 2026 (HTTP 200):
//   GET /onchain/networks/solana/new_pools
//   GET /onchain/networks/solana/trending_pools
//   GET /onchain/search/pools?query=…&network=solana
//   GET /onchain/networks/solana/tokens/{address}
//   GET /onchain/networks/solana/tokens/{address}/pools
//   GET /onchain/pools/megafilter?networks=solana   (Analyst+ only)

const DEFAULT_BASE_URL = "https://pro-api.coingecko.com/api/v3";

export function hasApiKey() {
  return Boolean(process.env.COINGECKO_API_KEY?.trim());
}

function baseUrl() {
  // Optional override, mainly so tests can point at a local mock upstream.
  return (process.env.COINGECKO_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

export class CoinGeckoError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "CoinGeckoError";
    this.status = status;
  }
}

export async function cgGet(path, params = {}) {
  const key = process.env.COINGECKO_API_KEY?.trim();
  if (!key) {
    throw new CoinGeckoError(
      "COINGECKO_API_KEY is not set — copy env.example to .env and fill it in, " +
        "or run without a key to use the clearly labelled demo mode.",
      0,
    );
  }

  const url = new URL(baseUrl() + path);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(name, String(value));
    }
  }

  let res;
  try {
    res = await fetch(url, {
      headers: { "x-cg-pro-api-key": key, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new CoinGeckoError(
      `Could not reach the CoinGecko API (${err.name === "TimeoutError" ? "request timed out" : "network error"}). ` +
        "Check your connection and try again.",
      0,
    );
  }

  if (!res.ok) {
    // Never echo the key or the raw upstream body back to the browser.
    const hint =
      res.status === 401 || res.status === 403
        ? "The key was rejected — check that COINGECKO_API_KEY is correct and that the plan includes Analyst-level onchain access."
        : res.status === 429
          ? "Rate limit hit — wait a moment and try again."
          : res.status === 404
            ? "CoinGecko has no record for that token or pool address on Solana."
            : res.status === 400
              ? "CoinGecko rejected the request parameters."
              : "CoinGecko returned an unexpected error.";
    throw new CoinGeckoError(`CoinGecko ${path} failed: HTTP ${res.status}. ${hint}`, res.status);
  }

  return res.json();
}

const INCLUDE = "base_token,dex";

export const endpoints = {
  newPools: () =>
    cgGet("/onchain/networks/solana/new_pools", { page: 1, include: INCLUDE }),
  trendingPools: () =>
    cgGet("/onchain/networks/solana/trending_pools", { page: 1, include: INCLUDE }),
  searchPools: (query) =>
    cgGet("/onchain/search/pools", { query, network: "solana", include: INCLUDE }),
  token: (address) => cgGet(`/onchain/networks/solana/tokens/${address}`),
  tokenPools: (address) =>
    cgGet(`/onchain/networks/solana/tokens/${address}/pools`, { page: 1, include: INCLUDE }),
  megafilter: (params) =>
    cgGet("/onchain/pools/megafilter", { networks: "solana", page: 1, include: INCLUDE, ...params }),
};

// --- Normalization -------------------------------------------------------
// CoinGecko onchain payloads are JSON:API shaped: `data` rows carry
// `attributes` plus `relationships`, and `included` holds the referenced
// tokens/dexes. The agent works with the flat shapes below only.

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

function includedIndex(payload) {
  const index = new Map();
  for (const row of payload?.included ?? []) index.set(row.id, row);
  return index;
}

export function normalizePool(row, included = new Map()) {
  const a = row?.attributes ?? {};
  const rel = row?.relationships ?? {};
  const baseToken = included.get(rel.base_token?.data?.id)?.attributes ?? {};
  const dex = included.get(rel.dex?.data?.id)?.attributes ?? {};
  const txns = a.transactions?.h24 ?? {};
  const volume24h = num(a.volume_usd?.h24);
  const liquidity = num(a.reserve_in_usd);
  const createdAt = a.pool_created_at ?? null;
  return {
    name: a.name ?? "Unknown pool",
    poolAddress: a.address ?? null,
    baseSymbol: baseToken.symbol ?? (a.name ?? "").split("/")[0]?.trim() ?? null,
    baseTokenAddress: baseToken.address ?? null,
    baseTokenName: baseToken.name ?? null,
    dex: dex.name ?? rel.dex?.data?.id ?? null,
    priceUsd: num(a.base_token_price_usd),
    liquidityUsd: liquidity,
    volume24hUsd: volume24h,
    volume1hUsd: num(a.volume_usd?.h1),
    change24hPct: num(a.price_change_percentage?.h24),
    change1hPct: num(a.price_change_percentage?.h1),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    buys24h: num(txns.buys),
    sells24h: num(txns.sells),
    traders24h: num(txns.unique_traders),
    txns24h:
      txns.buys !== undefined && txns.sells !== undefined
        ? Number(txns.buys) + Number(txns.sells)
        : null,
    turnover:
      volume24h !== null && liquidity ? volume24h / liquidity : null,
    createdAt,
    ageHours: createdAt
      ? Math.max(0, (Date.now() - Date.parse(createdAt)) / 3_600_000)
      : null,
  };
}

export function normalizePools(payload) {
  const included = includedIndex(payload);
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  return rows.map((row) => normalizePool(row, included));
}

export function normalizeToken(payload) {
  const a = payload?.data?.attributes ?? {};
  return {
    name: a.name ?? null,
    symbol: a.symbol ?? null,
    address: a.address ?? null,
    priceUsd: num(a.price_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    totalReserveUsd: num(a.total_reserve_in_usd),
    coingeckoCoinId: a.coingecko_coin_id ?? null,
  };
}
