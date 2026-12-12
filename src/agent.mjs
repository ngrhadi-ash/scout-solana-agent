// Scout — Solana long-tail research agent.
//
// Architecture, honestly stated: Scout is a deterministic, rule-based
// planner with real tool use, not an LLM. A question is parsed into an
// intent + parameters, the planner picks tools from the registry below,
// each tool calls CoinGecko onchain endpoints server-side, and the agent
// writes a short research memo where every number comes from the fetched
// payload (endpoint + fetch time are cited in the memo's sources).
// The planner is a single function (`planQuestion`) behind a small
// interface, so an LLM planner can replace it later without touching the
// tools, guardrails or memo writers.
//
// Guardrails: read-only. Scout never trades, never signs, never asks for
// keys or seed phrases, gives no financial advice, invents no external
// causes for price moves, and labels demo data whenever it is used.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CoinGeckoError,
  endpoints,
  hasApiKey,
  normalizePools,
  normalizeToken,
} from "./coingecko.mjs";
import {
  demoLongTailPools,
  demoNewPools,
  demoSearchPools,
  demoToken,
  demoTokenPools,
  demoTrendingPools,
} from "./demo-data.mjs";

// --- Formatting ----------------------------------------------------------

export const fmtUsd = (v) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  if (abs >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toPrecision(3)}`;
};
const fmtPct = (v) =>
  v === null || v === undefined || !Number.isFinite(v)
    ? "n/a"
    : `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
const fmtNum = (v) =>
  v === null || v === undefined || !Number.isFinite(v)
    ? "n/a"
    : Math.round(v).toLocaleString("en-US");
const fmtAge = (h) => {
  if (h === null || h === undefined || !Number.isFinite(h)) return "unknown age";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}m old`;
  if (h < 48) return `${h.toFixed(1)}h old`;
  return `${(h / 24).toFixed(1)}d old`;
};
const shortAddr = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? "n/a");

// --- Data source (live CoinGecko or labelled demo) ------------------------

export function mode() {
  return hasApiKey() ? "live" : "demo";
}

const cache = new Map();
const CACHE_TTL_MS = 60_000;

async function cached(key, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const value = await loader();
  cache.set(key, { at: Date.now(), value });
  return value;
}

// Each source call returns { records, source } where source cites the
// endpoint (or demo dataset) and fetch time for the memo.
const stamp = (endpoint, records) => ({
  records,
  source: { endpoint, fetchedAt: new Date().toISOString(), records: records.length },
});

const source = {
  async newPools() {
    if (mode() === "demo") return stamp("demo dataset: new pools (invented)", demoNewPools());
    const pools = await cached("new", async () => normalizePools(await endpoints.newPools()));
    return stamp("GET /onchain/networks/solana/new_pools", pools);
  },
  async trendingPools() {
    if (mode() === "demo") return stamp("demo dataset: trending pools (invented)", demoTrendingPools());
    const pools = await cached("trending", async () =>
      normalizePools(await endpoints.trendingPools()),
    );
    return stamp("GET /onchain/networks/solana/trending_pools", pools);
  },
  async searchPools(query) {
    if (mode() === "demo")
      return stamp(`demo dataset: pool search "${query}" (invented)`, demoSearchPools(query));
    const pools = await cached(`search:${query.toLowerCase()}`, async () =>
      normalizePools(await endpoints.searchPools(query)),
    );
    return stamp(`GET /onchain/search/pools?query=${query}&network=solana`, pools);
  },
  async token(address) {
    if (mode() === "demo") {
      const token = demoToken(address);
      return stamp("demo dataset: token (invented)", token ? [token] : []);
    }
    const token = await cached(`token:${address}`, async () =>
      normalizeToken(await endpoints.token(address)),
    );
    return stamp(`GET /onchain/networks/solana/tokens/${shortAddr(address)}`, [token]);
  },
  async tokenPools(address) {
    if (mode() === "demo")
      return stamp("demo dataset: token pools (invented)", demoTokenPools(address));
    const pools = await cached(`tokenPools:${address}`, async () =>
      normalizePools(await endpoints.tokenPools(address)),
    );
    return stamp(
      `GET /onchain/networks/solana/tokens/${shortAddr(address)}/pools`,
      pools,
    );
  },
  async megafilterSlice(minVolume, maxVolume) {
    if (mode() === "demo") {
      const pools = demoLongTailPools().filter(
        (p) => p.volume24hUsd >= minVolume && p.volume24hUsd <= maxVolume,
      );
      return stamp(
        `demo dataset: long-tail slice $${minVolume}–$${maxVolume} 24h volume (invented)`,
        pools,
      );
    }
    const pools = await cached(`mega:${minVolume}:${maxVolume}`, async () =>
      normalizePools(
        await endpoints.megafilter({
          h24_volume_usd_min: minVolume,
          h24_volume_usd_max: maxVolume,
          sort: "h24_volume_usd_desc",
        }),
      ),
    );
    return stamp(
      `GET /onchain/pools/megafilter?networks=solana&h24_volume_usd_min=${minVolume}&h24_volume_usd_max=${maxVolume}`,
      pools,
    );
  },
};

// --- Planner --------------------------------------------------------------
// Deterministic intent + parameter extraction for simple English and
// Indonesian questions. This is the seam where an LLM planner would slot in.

const ADDRESS_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/;

function extractParams(q) {
  const lower = q.toLowerCase();
  const params = {};
  const address = q.match(ADDRESS_RE)?.[0];
  if (address) params.address = address;

  const STOPWORDS = new Set([
    "TOKEN", "POOL", "POOLS", "MY", "THE", "A", "AN", "ON", "OF", "FOR",
    "ME", "IT", "THIS", "THAT", "NEW", "DAILY", "BRIEF", "WATCHLIST",
    "SOLANA", "MARKET", "PASAR", "HARI", "INI",
  ]);
  const dollarTicker = q.match(/\$([A-Za-z][A-Za-z0-9]{1,11})\b/)?.[1];
  const keywordMatches = [
    ...q.matchAll(
      /\b(?:token|cek|check|research|analisis|analyze|about|tentang|pantau|watch|add|tambah(?:kan)?|hapus|remove)\s+\$?([A-Za-z][A-Za-z0-9]{1,11})\b/gi,
    ),
  ].map((m) => m[1]);
  const afterKeyword = keywordMatches.find((w) => !STOPWORDS.has(w.toUpperCase()));
  const upperWord = q
    .split(/[^A-Za-z0-9$]+/)
    .find(
      (w) =>
        /^[A-Z][A-Z0-9]{1,11}$/.test(w) &&
        !STOPWORDS.has(w) &&
        !["SOL", "USDC", "USDT", "USD", "AI"].includes(w),
    );
  const ticker = dollarTicker ?? afterKeyword ?? upperWord;
  if (ticker && !params.address) params.ticker = ticker.toUpperCase();

  const money = (re) => {
    const m = lower.match(re);
    if (!m) return undefined;
    const n = Number(m[1].replace(/,/g, ""));
    return Number.isFinite(n) ? n * (m[2] === "k" ? 1000 : m[2] === "m" ? 1_000_000 : 1) : undefined;
  };
  params.minLiquidity =
    money(/(?:liquidity|likuiditas)(?:\s*(?:min|minimum|at least|di atas|>=?))?\s*\$?([\d,]+(?:\.\d+)?)(k|m)?/) ??
    money(/\$([\d,]+(?:\.\d+)?)(k|m)?\s*(?:liquidity|likuiditas)/);
  params.minVolume =
    money(/(?:volume)(?:\s*(?:min|minimum|at least|di atas|>=?))?\s*\$?([\d,]+(?:\.\d+)?)(k|m)?/) ??
    money(/\$([\d,]+(?:\.\d+)?)(k|m)?\s*(?:volume)/);
  const limit = lower.match(/\b(?:top|first|show|tampilkan)?\s*(\d{1,2})\s*(?:pools?|tokens?|results?|hasil)\b/);
  if (limit) params.limit = Math.min(20, Math.max(1, Number(limit[1])));
  return params;
}

export function planQuestion(question) {
  const q = String(question ?? "").trim();
  const lower = q.toLowerCase();
  const params = extractParams(q);

  const has = (...words) => words.some((w) => lower.includes(w));
  let intent = "unknown";
  if (has("watchlist", "pantau", "watch list") || /^\s*(watch|pantau)\s+\S+/i.test(q)) {
    intent = has("hapus", "remove", "delete")
      ? "watchlist_remove"
      : has("cek", "check", "status", "show", "lihat", "tampilkan") &&
          has("watchlist", "watch list")
        ? "watchlist_check"
        : "watchlist_add";
  } else if (has("new pool", "pool baru", "baru listing", "new listing", "just launched", "baru rilis", "scout new")) {
    intent = "new_pool_scout";
  } else if (
    has("why", "kenapa", "mengapa") &&
    has("move", "naik", "turun", "pump", "dump", "up", "down", "bergerak", "melonjak", "anjlok")
  ) {
    intent = "why_did_it_move";
  } else if (
    has("brief", "ringkasan", "daily", "pasar hari ini", "market today", "market overview", "overview pasar")
  ) {
    intent = "daily_brief";
  } else if (
    params.address ||
    params.ticker ||
    has("due diligence", "cek token", "check token", "research", "analisis", "analyze", "token")
  ) {
    intent = "token_due_diligence";
  }
  return { intent, params, question: q };
}

// --- Watchlist (local memory) ----------------------------------------------

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WATCHLIST_PATH =
  process.env.WATCHLIST_PATH || join(ROOT, "data", "watchlist.json");
let watchlistMemory = null;

export async function loadWatchlist() {
  if (watchlistMemory) return watchlistMemory;
  try {
    watchlistMemory = JSON.parse(await readFile(WATCHLIST_PATH, "utf8"));
    if (!Array.isArray(watchlistMemory)) watchlistMemory = [];
  } catch {
    watchlistMemory = [];
  }
  return watchlistMemory;
}

async function saveWatchlist() {
  try {
    await mkdir(dirname(WATCHLIST_PATH), { recursive: true });
    await writeFile(WATCHLIST_PATH, JSON.stringify(watchlistMemory, null, 2));
  } catch {
    /* in-memory only (e.g. read-only filesystem) — still works for the session */
  }
}

export async function watchlistAdd(item) {
  const list = await loadWatchlist();
  const key = (item.address ?? item.ticker ?? "").toLowerCase();
  if (!list.some((w) => (w.address ?? w.ticker ?? "").toLowerCase() === key)) {
    list.push({ ...item, addedAt: new Date().toISOString(), lastCheck: null });
    await saveWatchlist();
  }
  return list;
}

export async function watchlistRemove(key) {
  const list = await loadWatchlist();
  const k = String(key ?? "").toLowerCase();
  watchlistMemory = list.filter(
    (w) => (w.address ?? "").toLowerCase() !== k && (w.ticker ?? "").toLowerCase() !== k,
  );
  await saveWatchlist();
  return watchlistMemory;
}

// --- Tool registry ----------------------------------------------------------

export const TOOLS = [
  {
    name: "new_pool_scout",
    description:
      "Scout newly created Solana pools and screen them with risk rules (minimum liquidity, minimum 24h volume, maximum age). Returns pools that pass plus rejection reasons.",
    inputSchema: {
      type: "object",
      properties: {
        minLiquidity: { type: "number", description: "Minimum pool liquidity in USD (default 1000)" },
        minVolume: { type: "number", description: "Minimum 24h volume in USD (default 250)" },
        limit: { type: "number", description: "Max pools to report (default 5)" },
      },
    },
  },
  {
    name: "token_due_diligence",
    description:
      "Due-diligence memo for a Solana token by ticker or mint address: price, largest pools, total liquidity, 24h volume, FDV/market cap, pool age, transactions and derived risk flags.",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string" },
        address: { type: "string", description: "Solana mint address" },
      },
    },
  },
  {
    name: "why_did_it_move",
    description:
      "Explain a large 24h price move using only observable onchain data (turnover, transactions, buy/sell balance, liquidity depth, pool age). States data limits; never invents external causes.",
    inputSchema: {
      type: "object",
      properties: { ticker: { type: "string" }, address: { type: "string" } },
    },
  },
  {
    name: "daily_brief",
    description:
      "Daily long-tail market brief from CoinGecko megafilter volume slices plus new pools: most active, newest healthy, and fading pools, with figures.",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
  {
    name: "watchlist_add",
    description: "Add a token ticker or address to the local watchlist memory.",
    inputSchema: {
      type: "object",
      properties: { ticker: { type: "string" }, address: { type: "string" } },
    },
  },
  {
    name: "watchlist_remove",
    description: "Remove a token from the local watchlist memory.",
    inputSchema: {
      type: "object",
      properties: { ticker: { type: "string" }, address: { type: "string" } },
    },
  },
  {
    name: "watchlist_check",
    description: "Re-check every watchlist token against current CoinGecko data.",
    inputSchema: { type: "object", properties: {} },
  },
];

// --- Memo helpers -----------------------------------------------------------

const poolLine = (p) =>
  `${p.name} (${p.dex ?? "unknown DEX"}) — liquidity ${fmtUsd(p.liquidityUsd)}, ` +
  `24h volume ${fmtUsd(p.volume24hUsd)}, 24h change ${fmtPct(p.change24hPct)}, ` +
  `${fmtNum(p.txns24h)} txns, ${fmtAge(p.ageHours)}`;

const poolItem = (p) => ({
  name: p.name,
  symbol: p.baseSymbol,
  dex: p.dex,
  poolAddress: p.poolAddress,
  baseTokenAddress: p.baseTokenAddress,
  priceUsd: p.priceUsd,
  liquidityUsd: p.liquidityUsd,
  volume24hUsd: p.volume24hUsd,
  change24hPct: p.change24hPct,
  txns24h: p.txns24h,
  ageHours: p.ageHours,
  solscanUrl: p.poolAddress && !p.poolAddress.startsWith("Demo")
    ? `https://solscan.io/account/${p.poolAddress}`
    : null,
});

const GUARDRAIL_NOTE =
  "Read-only research memo. Scout does not trade, sign transactions, or give financial advice. " +
  "Every figure above comes from the cited CoinGecko data; risk flags are this project's own derivations, not CoinGecko fields.";

// --- Tool implementations ---------------------------------------------------
// Each returns { memo, sources } and records its steps in `trace`.

async function toolNewPoolScout(params, trace) {
  const minLiquidity = params.minLiquidity ?? 1000;
  const minVolume = params.minVolume ?? 250;
  const limit = params.limit ?? 5;
  const { records: pools, source: src } = await step(trace, "fetch_new_pools", {}, () =>
    source.newPools(),
  );
  const passed = [];
  const rejected = [];
  for (const p of pools) {
    const reasons = [];
    if ((p.liquidityUsd ?? 0) < minLiquidity)
      reasons.push(`liquidity ${fmtUsd(p.liquidityUsd)} < ${fmtUsd(minLiquidity)}`);
    if ((p.volume24hUsd ?? 0) < minVolume)
      reasons.push(`24h volume ${fmtUsd(p.volume24hUsd)} < ${fmtUsd(minVolume)}`);
    if (p.ageHours !== null && p.ageHours > 72) reasons.push(`not new anymore (${fmtAge(p.ageHours)})`);
    (reasons.length ? rejected : passed).push({ pool: p, reasons });
  }
  passed.sort((a, b) => (b.pool.volume24hUsd ?? 0) - (a.pool.volume24hUsd ?? 0));
  trace.push({
    step: "apply_risk_rules",
    tool: "new_pool_scout",
    params: { minLiquidity, minVolume },
    status: "ok",
    records: passed.length,
    detail: `${passed.length} passed, ${rejected.length} rejected`,
  });
  const shown = passed.slice(0, limit);
  return {
    sources: [src],
    memo: {
      title: "New-pool scout brief",
      summary:
        `Scanned ${pools.length} newest Solana pools. ${passed.length} pass the risk screen ` +
        `(liquidity ≥ ${fmtUsd(minLiquidity)}, 24h volume ≥ ${fmtUsd(minVolume)}); ${rejected.length} were rejected.`,
      sections: [
        {
          heading: "Pools that pass the screen",
          lines: shown.length
            ? shown.map(({ pool: p }) => poolLine(p))
            : ["None of the newest pools pass the current screen. Try lowering the liquidity threshold."],
        },
        {
          heading: "Why the rest were rejected (examples)",
          lines: rejected
            .slice(0, 5)
            .map(({ pool: p, reasons }) => `${p.name} — ${reasons.join("; ")}`),
        },
      ],
      items: shown.map(({ pool: p }) => poolItem(p)),
    },
  };
}

async function resolveToken(params, trace) {
  // Returns { token, pools, sources } or null when nothing was found.
  const sources = [];
  if (params.address) {
    const t = await step(trace, "fetch_token", { address: shortAddr(params.address) }, () =>
      source.token(params.address),
    );
    sources.push(t.source);
    const p = await step(trace, "fetch_token_pools", { address: shortAddr(params.address) }, () =>
      source.tokenPools(params.address),
    );
    sources.push(p.source);
    if (!t.records[0] && !p.records.length) return null;
    return { token: t.records[0] ?? null, pools: p.records, sources };
  }
  const query = params.ticker;
  if (!query) return null;
  const s = await step(trace, "search_pools", { query }, () => source.searchPools(query));
  sources.push(s.source);
  const match =
    s.records.find((p) => (p.baseSymbol ?? "").toUpperCase() === query.toUpperCase()) ??
    s.records[0];
  if (!match?.baseTokenAddress) return null;
  const t = await step(
    trace,
    "fetch_token",
    { address: shortAddr(match.baseTokenAddress) },
    () => source.token(match.baseTokenAddress),
  );
  sources.push(t.source);
  const p = await step(
    trace,
    "fetch_token_pools",
    { address: shortAddr(match.baseTokenAddress) },
    () => source.tokenPools(match.baseTokenAddress),
  );
  sources.push(p.source);
  return {
    token: t.records[0] ?? null,
    pools: p.records.length ? p.records : s.records,
    sources,
  };
}

function riskFlags(token, pools) {
  const flags = [];
  const totalReserve =
    token?.totalReserveUsd ??
    pools.reduce((sum, p) => sum + (p.liquidityUsd ?? 0), 0);
  const top = [...pools].sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0))[0];
  if (totalReserve < 10_000)
    flags.push(`Very thin total liquidity (${fmtUsd(totalReserve)} across pools) — small trades can move the price a lot.`);
  else if (totalReserve < 50_000)
    flags.push(`Thin total liquidity (${fmtUsd(totalReserve)} across pools).`);
  if (top && totalReserve > 0 && top.liquidityUsd / totalReserve > 0.7 && pools.length > 1)
    flags.push(
      `Liquidity is concentrated: the largest pool (${top.name} on ${top.dex ?? "?"}) holds ${((top.liquidityUsd / totalReserve) * 100).toFixed(0)}% of reserves.`,
    );
  if (pools.length === 1)
    flags.push("Only one pool found — no alternative venue if that pool dries up.");
  if (top && top.ageHours !== null && top.ageHours < 24)
    flags.push(`Largest pool is very new (${fmtAge(top.ageHours)}) — little trading history to judge.`);
  const turnover = top?.turnover;
  if (turnover !== null && turnover !== undefined && turnover > 3)
    flags.push(`High turnover in the largest pool (${turnover.toFixed(1)}× liquidity traded in 24h) — churn, not necessarily depth.`);
  if (top && top.buys24h !== null && top.sells24h !== null && top.sells24h > top.buys24h * 1.5)
    flags.push(`Sell-heavy flow in the largest pool (${fmtNum(top.sells24h)} sells vs ${fmtNum(top.buys24h)} buys in 24h).`);
  return { flags, totalReserve, top };
}

async function toolDueDiligence(params, trace) {
  const resolved = await resolveToken(params, trace);
  if (!resolved) {
    return {
      sources: [],
      memo: {
        title: "Token due diligence",
        summary: `I could not find a Solana token matching "${params.ticker ?? params.address ?? ""}" in CoinGecko onchain data. Check the ticker or paste the mint address.`,
        sections: [],
        items: [],
      },
    };
  }
  const { token, pools, sources } = resolved;
  const { flags, totalReserve, top } = riskFlags(token, pools);
  trace.push({
    step: "derive_risk_flags",
    tool: "token_due_diligence",
    params: {},
    status: "ok",
    records: flags.length,
    detail: `${flags.length} risk flag(s) derived`,
  });
  const label = token ? `${token.name} (${token.symbol})` : (top?.name ?? "Token");
  const sorted = [...pools].sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
  return {
    sources,
    memo: {
      title: `Due diligence: ${label}`,
      summary:
        `${label} trades at ${fmtUsd(token?.priceUsd ?? top?.priceUsd)} with ${fmtUsd(totalReserve)} total pool liquidity ` +
        `and ${fmtUsd(token?.volume24hUsd)} of 24h volume across ${pools.length} pool(s) found. ` +
        (flags.length ? `${flags.length} risk flag(s) below.` : "No risk flags triggered by Scout's rules."),
      sections: [
        {
          heading: "Key figures",
          lines: [
            `Price: ${fmtUsd(token?.priceUsd ?? top?.priceUsd)}`,
            `FDV: ${fmtUsd(token?.fdvUsd)} · Market cap: ${fmtUsd(token?.marketCapUsd)}`,
            `Total liquidity (all pools): ${fmtUsd(totalReserve)}`,
            `24h volume (token total): ${fmtUsd(token?.volume24hUsd)}`,
            `Mint: ${token?.address ?? top?.baseTokenAddress ?? "n/a"}`,
          ],
        },
        {
          heading: "Largest pools",
          lines: sorted.slice(0, 5).map(poolLine),
        },
        {
          heading: "Risk flags (Scout's own derivations)",
          lines: flags.length ? flags : ["None triggered: liquidity, concentration, age and flow checks all pass."],
        },
      ],
      items: sorted.slice(0, 5).map(poolItem),
    },
  };
}

async function toolWhyDidItMove(params, trace) {
  let pool = null;
  const sources = [];
  if (params.ticker || params.address) {
    const resolved = await resolveToken(params, trace);
    if (resolved) {
      sources.push(...resolved.sources);
      pool = [...resolved.pools].sort(
        (a, b) => (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0),
      )[0];
    }
  }
  if (!pool) {
    const t = await step(trace, "fetch_trending_pools", {}, () => source.trendingPools());
    sources.push(t.source);
    pool = [...t.records].sort(
      (a, b) => Math.abs(b.change24hPct ?? 0) - Math.abs(a.change24hPct ?? 0),
    )[0];
  }
  if (!pool) {
    return {
      sources,
      memo: {
        title: "Why did it move?",
        summary: "No pool data was available to explain a move right now.",
        sections: [],
        items: [],
      },
    };
  }
  const direction = (pool.change24hPct ?? 0) >= 0 ? "up" : "down";
  const observations = [
    `Price moved ${fmtPct(pool.change24hPct)} in 24h (${fmtPct(pool.change1hPct)} in the last hour) in ${pool.name} on ${pool.dex ?? "an unknown DEX"}.`,
    `24h volume was ${fmtUsd(pool.volume24hUsd)} against ${fmtUsd(pool.liquidityUsd)} of liquidity — turnover of ${pool.turnover ? pool.turnover.toFixed(2) : "n/a"}×. ` +
      (pool.turnover > 1
        ? "More value traded than the pool holds, so price impact per trade was likely large."
        : "Volume stayed below pool depth, so the move happened without extreme churn."),
    `Flow: ${fmtNum(pool.buys24h)} buys vs ${fmtNum(pool.sells24h)} sells from ${fmtNum(pool.traders24h)} unique traders in 24h.`,
    `Pool age: ${fmtAge(pool.ageHours)}${pool.ageHours !== null && pool.ageHours < 48 ? " — very young pools routinely swing double digits on small flow" : ""}.`,
  ];
  trace.push({
    step: "explain_move_from_data",
    tool: "why_did_it_move",
    params: { pool: pool.name },
    status: "ok",
    records: 1,
    detail: `${pool.name} ${fmtPct(pool.change24hPct)} in 24h`,
  });
  return {
    sources,
    memo: {
      title: `Why did ${pool.baseSymbol ?? pool.name} move ${direction}?`,
      summary:
        `${pool.name} is ${direction} ${fmtPct(pool.change24hPct)} over 24h. ` +
        "Here is what the onchain data can and cannot say about it.",
      sections: [
        { heading: "What the data shows", lines: observations },
        {
          heading: "What the data cannot tell us",
          lines: [
            "CoinGecko pool data shows trading activity, not causes. News, social posts, listings, or a single large wallet's intent are not in this data, so Scout does not guess at them.",
            "Treat the observations above as market microstructure, not an explanation of fundamentals.",
          ],
        },
      ],
      items: [poolItem(pool)],
    },
  };
}

async function toolDailyBrief(params, trace) {
  const limit = params.limit ?? 5;
  const active = await step(
    trace,
    "megafilter_slice",
    { h24VolumeUsd: "5000–100000" },
    () => source.megafilterSlice(5000, 100000),
  );
  const quiet = await step(
    trace,
    "megafilter_slice",
    { h24VolumeUsd: "100–5000" },
    () => source.megafilterSlice(100, 5000),
  );
  const fresh = await step(trace, "fetch_new_pools", {}, () => source.newPools());
  const sources = [active.source, quiet.source, fresh.source];

  const mostActive = [...active.records]
    .sort((a, b) => (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0))
    .slice(0, limit);
  const newestHealthy = fresh.records
    .filter((p) => (p.liquidityUsd ?? 0) >= 1000 && (p.volume24hUsd ?? 0) >= 250)
    .sort((a, b) => (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0))
    .slice(0, limit);
  const fading = quiet.records
    .filter((p) => (p.liquidityUsd ?? 0) >= 10000)
    .sort((a, b) => (a.volume24hUsd ?? 0) - (b.volume24hUsd ?? 0))
    .slice(0, limit);
  const totalVolume = [...active.records, ...quiet.records].reduce(
    (sum, p) => sum + (p.volume24hUsd ?? 0),
    0,
  );
  trace.push({
    step: "compose_brief",
    tool: "daily_brief",
    params: { limit },
    status: "ok",
    records: active.records.length + quiet.records.length + fresh.records.length,
    detail: "active + quiet slices + new pools combined",
  });
  return {
    sources,
    memo: {
      title: "Daily long-tail brief",
      summary:
        `Across the sampled long-tail slices (${active.records.length + quiet.records.length} pools), ` +
        `24h volume totals ${fmtUsd(totalVolume)}. ${newestHealthy.length} new pools pass Scout's health screen.`,
      sections: [
        { heading: "Most active long-tail pools", lines: mostActive.map(poolLine) },
        {
          heading: "Newest healthy pools",
          lines: newestHealthy.length ? newestHealthy.map(poolLine) : ["No new pool passes the health screen right now."],
        },
        {
          heading: "Fading: real liquidity, little trading",
          lines: fading.length ? fading.map(poolLine) : ["No fading pools in the sampled slice."],
        },
      ],
      items: mostActive.map(poolItem),
    },
  };
}

async function toolWatchlistAdd(params, trace) {
  const item = params.address
    ? { address: params.address, ticker: null, label: shortAddr(params.address) }
    : { ticker: params.ticker ?? null, address: null, label: params.ticker ?? "?" };
  if (!item.ticker && !item.address) {
    return {
      sources: [],
      memo: {
        title: "Watchlist",
        summary: "Tell me which token to watch, e.g. “watch BONK” or paste a mint address.",
        sections: [],
        items: [],
      },
    };
  }
  const list = await step(trace, "watchlist_add", { item: item.label }, async () => ({
    records: await watchlistAdd(item),
    source: null,
  })).then((r) => r.records);
  return {
    sources: [],
    memo: {
      title: "Watchlist updated",
      summary: `Now watching ${item.label}. Watchlist holds ${list.length} token(s). Ask “check my watchlist” any time for a fresh status.`,
      sections: [
        { heading: "Watching", lines: list.map((w) => `${w.label} (added ${w.addedAt.slice(0, 10)})`) },
      ],
      items: [],
    },
  };
}

async function toolWatchlistRemove(params, trace) {
  const key = params.address ?? params.ticker ?? "";
  const list = await step(trace, "watchlist_remove", { item: key }, async () => ({
    records: await watchlistRemove(key),
    source: null,
  })).then((r) => r.records);
  return {
    sources: [],
    memo: {
      title: "Watchlist updated",
      summary: key
        ? `Removed ${key} if it was present. Watchlist holds ${list.length} token(s).`
        : "Tell me which token to remove, e.g. “remove BONK from watchlist”.",
      sections: [
        { heading: "Watching", lines: list.length ? list.map((w) => w.label) : ["(empty)"] },
      ],
      items: [],
    },
  };
}

async function toolWatchlistCheck(params, trace) {
  const list = await loadWatchlist();
  if (!list.length) {
    return {
      sources: [],
      memo: {
        title: "Watchlist check",
        summary: "Your watchlist is empty. Say “watch BONK” (or any ticker/address) to add one.",
        sections: [],
        items: [],
      },
    };
  }
  const sources = [];
  const lines = [];
  const items = [];
  for (const entry of list) {
    const resolved = await resolveToken(
      { ticker: entry.ticker ?? undefined, address: entry.address ?? undefined },
      trace,
    );
    if (!resolved) {
      lines.push(`${entry.label} — no current CoinGecko data found.`);
      continue;
    }
    sources.push(...resolved.sources);
    const { flags, totalReserve, top } = riskFlags(resolved.token, resolved.pools);
    entry.lastCheck = new Date().toISOString();
    lines.push(
      `${entry.label} — price ${fmtUsd(resolved.token?.priceUsd ?? top?.priceUsd)}, ` +
        `liquidity ${fmtUsd(totalReserve)}, 24h volume ${fmtUsd(resolved.token?.volume24hUsd)}, ` +
        `largest pool 24h change ${fmtPct(top?.change24hPct)}, ${flags.length} risk flag(s).`,
    );
    if (top) items.push(poolItem(top));
  }
  await saveWatchlist();
  return {
    sources,
    memo: {
      title: "Watchlist check",
      summary: `Re-checked ${list.length} watched token(s) against current data.`,
      sections: [{ heading: "Status", lines }],
      items,
    },
  };
}

const TOOL_IMPLS = {
  new_pool_scout: toolNewPoolScout,
  token_due_diligence: toolDueDiligence,
  why_did_it_move: toolWhyDidItMove,
  daily_brief: toolDailyBrief,
  watchlist_add: toolWatchlistAdd,
  watchlist_remove: toolWatchlistRemove,
  watchlist_check: toolWatchlistCheck,
};

// Records one execution-trace step around a tool/source call.
async function step(trace, name, params, fn) {
  const started = Date.now();
  try {
    const result = await fn();
    trace.push({
      step: name,
      params,
      status: "ok",
      durationMs: Date.now() - started,
      records: result?.records?.length ?? null,
    });
    return result;
  } catch (err) {
    trace.push({
      step: name,
      params,
      status: "error",
      durationMs: Date.now() - started,
      detail: err instanceof CoinGeckoError ? err.message : "Unexpected error",
    });
    throw err;
  }
}

function helpMemo() {
  return {
    title: "What Scout can do",
    summary:
      "I am a read-only Solana research agent. Ask in English or Indonesian, for example:",
    sections: [
      {
        heading: "Example questions",
        lines: [
          "“Scout new pools with at least $5k liquidity” — new_pool_scout",
          "“Due diligence on BONK” / “Cek token BONK” — token_due_diligence",
          "“Why did BONK move?” / “Kenapa BONK naik?” — why_did_it_move",
          "“Daily brief” / “Ringkasan pasar hari ini” — daily_brief",
          "“Watch BONK”, then “Check my watchlist” — watchlist memory",
        ],
      },
    ],
    items: [],
  };
}

// --- Agent entry points -----------------------------------------------------

export async function runTool(name, params = {}) {
  const impl = TOOL_IMPLS[name];
  if (!impl) throw new Error(`Unknown tool: ${name}`);
  const trace = [
    { step: "plan", tool: name, params, status: "ok", detail: `intent → ${name}` },
  ];
  const { memo, sources } = await impl(params, trace);
  return {
    mode: mode(),
    intent: name,
    params,
    trace,
    memo: { ...memo, sources, guardrailNote: GUARDRAIL_NOTE },
    watchlist: await loadWatchlist(),
  };
}

export async function askAgent(question) {
  const plan = planQuestion(question);
  if (plan.intent === "unknown") {
    return {
      mode: mode(),
      intent: "unknown",
      params: plan.params,
      trace: [
        {
          step: "plan",
          status: "ok",
          detail: "no intent matched — returning capability list instead of guessing",
        },
      ],
      memo: { ...helpMemo(), sources: [], guardrailNote: GUARDRAIL_NOTE },
      watchlist: await loadWatchlist(),
    };
  }
  const result = await runTool(plan.intent, plan.params);
  result.trace[0].detail = `question → intent ${plan.intent}`;
  return result;
}
