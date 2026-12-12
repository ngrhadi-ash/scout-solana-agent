# Scout — Solana Long-tail Research Agent

**Ask questions about Solana's long tail. Get a research memo where every
number is traced back to the CoinGecko data it came from.**

Thousands of Solana pools trade far below the trending lists. Checking them
by hand means juggling explorers, DEX pages and spreadsheets. Scout is a
read-only research agent: you ask in plain English or Indonesian, it plans
a short multi-step investigation, calls CoinGecko onchain tools
server-side, and writes a memo — with the full execution trace (tool,
parameters, status, duration, record count) visible next to it, and every
figure cited to its endpoint and fetch time.

Built for the **Long Tail hackathon** (Superteam × CoinGecko), **AI Agents**
track. Scout is a different project from a pool screener dashboard: it is
an agent with a planner, a tool registry, guardrails and watchlist memory,
not a table you filter yourself.

## Screenshots

Taken with live CoinGecko Analyst data on 12 December 2026 (badge shows
“Live · CoinGecko”; the daily brief sampled 40 long-tail pools totalling
$2.09M of 24h volume, the BONK memo read $1.25M of pool liquidity, and the
new-pool scout passed 2 of the 20 newest pools):

![Daily brief memo with execution trace](docs/screenshot-daily-brief.png)

![Token due-diligence memo with risk flags](docs/screenshot-due-diligence.png)

![New-pool scout brief and watchlist](docs/screenshot-new-pools.png)

A short narrated demo video (98 seconds, English voice-over with captions) is in [`docs/demo-narrated.mp4`](docs/demo-narrated.mp4). A silent captioned version is in [`docs/demo.mp4`](docs/demo.mp4).

## What the agent can do

| Tool | Example question | What happens |
| --- | --- | --- |
| `new_pool_scout` | “Scout new pools with at least $5k liquidity” | Fetches the newest Solana pools, applies risk rules (min liquidity, min 24h volume, max age), reports pools that pass and why the rest were rejected |
| `token_due_diligence` | “Due diligence on BONK” / “Cek token BONK” | Resolves ticker → mint via pool search, fetches token + its pools, summarises price, liquidity, volume, FDV/market cap, pool age, transactions, and derived risk flags |
| `why_did_it_move` | “Why did BONK move?” / “Kenapa BONK naik?” | Explains a large 24h move from observable data only: turnover, buy/sell flow, trader count, liquidity depth, pool age — and states what the data cannot tell us |
| `daily_brief` | “Daily brief” / “Ringkasan pasar hari ini” | Combines CoinGecko megafilter volume slices with new pools: most active, newest healthy, and fading pools |
| `watchlist_add` / `watchlist_remove` / `watchlist_check` | “Watch BONK”, “Check my watchlist” | Local watchlist memory (persisted to `data/watchlist.json`, gitignored); re-checks each token against current data |

Questions are parsed by a deterministic planner (intent + parameter
extraction: ticker, mint address, liquidity/volume thresholds, result
count) in English and simple Indonesian.

## Honest architecture note

Scout is a **rule-based planner with real tool use — it does not claim to
be an LLM**. The planner is one function (`planQuestion` in
`src/agent.mjs`) behind a small interface: question → intent + parameters
→ tool calls → memo. An LLM planner can replace that function later
without touching the tools, guardrails, trace or memo writers. What is
real today: multi-step tool execution, parameter extraction, an execution
trace, sourced memos, watchlist memory, and an MCP-like JSON-RPC surface
(below) so other agents can call Scout's tools.

## Guardrails

- **Read-only.** Scout never trades, never signs transactions, and never
  asks for API keys, private keys or seed phrases.
- **No financial advice.** Memos report figures and derived risk flags;
  they never say buy or sell.
- **No invented causes.** `why_did_it_move` explains market
  microstructure from pool data and explicitly states that news/social
  causes are not in the data.
- **Sourced numbers.** Every memo lists the CoinGecko endpoints used,
  record counts and fetch times. Risk flags are labelled as this
  project's own derivations, not CoinGecko fields.
- **Demo data is labelled.** Without an API key the UI shows a demo
  banner and memos cite the invented demo dataset as their source.

## MCP-like tool surface

Other agents and tools can discover and call Scout over JSON-RPC:

```bash
curl -s localhost:3000/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

curl -s localhost:3000/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call",
       "params":{"name":"token_due_diligence","arguments":{"ticker":"BONK"}}}'
```

`tools/call` returns the memo as text content plus the full structured
result (intent, trace, memo, watchlist).

## Setup

Requirements: Node.js ≥ 20.12. No external dependencies — nothing to install.

```bash
git clone <repo-url>
cd <repo>
cp env.example .env   # then fill in your own COINGECKO_API_KEY
npm start             # or: node server.mjs
```

Then open http://localhost:3000.

- With `COINGECKO_API_KEY` set in `.env` (or the environment), Scout uses
  **live** Solana data from CoinGecko. The megafilter endpoint used by
  `daily_brief` requires Analyst-level access or above.
- Without a key, it runs in **demo mode** on invented sample pools/tokens
  (fake `Demo…` addresses) with a visible banner.
- `PORT` in `.env` changes the local port (default `3000`).

`env.example` (never commit `.env`, never put a real key in `env.example`):

```dotenv
COINGECKO_API_KEY=
PORT=3000
```

The API key is read **server-side only** (`server.mjs` / `src/coingecko.mjs`)
and sent to CoinGecko in the `x-cg-pro-api-key` header. The browser only
talks to this app's own `/api/*` endpoints and never sees the key.

Deep links for demos/screenshots: `?ask=daily-brief`, `?ask=new-pools`,
`?ask=due-diligence`, `?ask=why-move`.

## How CoinGecko API is used

CoinGecko onchain data is the agent's only market-data source; every tool
is built on it. All endpoints below were verified live against the
Analyst plan on 12 December 2026 (HTTP 200):

| Endpoint | Used by |
| --- | --- |
| `GET /onchain/networks/solana/new_pools?include=base_token,dex` | `new_pool_scout`, `daily_brief` |
| `GET /onchain/networks/solana/trending_pools?include=base_token,dex` | `why_did_it_move` (biggest mover when no token is named) |
| `GET /onchain/search/pools?query=…&network=solana&include=base_token,dex` | ticker → mint resolution in `token_due_diligence`, `why_did_it_move`, watchlist checks |
| `GET /onchain/networks/solana/tokens/{address}` | token price, 24h volume, FDV/market cap, total reserve |
| `GET /onchain/networks/solana/tokens/{address}/pools?include=base_token,dex` | per-pool liquidity, volume, price change, transactions, pool age |
| `GET /onchain/pools/megafilter?networks=solana&h24_volume_usd_min=…&h24_volume_usd_max=…` | `daily_brief` long-tail volume slices (Analyst+ only) |

Responses are JSON:API shaped; `src/coingecko.mjs` normalises pool/token
attributes plus the `included` base-token and DEX records into flat
objects the tools reason over. Results are cached server-side for 60
seconds to respect rate limits. Errors are mapped to clear messages
(401/403 key or plan, 404 unknown token, 429 rate limit) without ever
echoing the key or the raw upstream body to the browser.

Attribution: the UI footer credits CoinGecko, the mode badge shows
“Live · CoinGecko”, and every memo cites its CoinGecko endpoints.

## How Solana is used

Scout researches the Solana ecosystem specifically:

- All CoinGecko queries are scoped to the **Solana network**
  (`networks=solana`, `/onchain/networks/solana/…`): Solana liquidity
  pools across Raydium, Orca, Meteora, Pump.fun and other Solana DEXes,
  with Solana mint addresses as token identity.
- Memos link each pool to **Solscan** (`solscan.io/account/{pool}`) so a
  reader can verify the pool onchain in one click.
- The watchlist stores Solana tickers/mint addresses and re-checks them
  against current Solana pool data.
- The agent is deliberately **read-only on Solana**: it observes pools
  and tokens but never connects a wallet, signs, or trades. That is a
  guardrail choice for a research agent, stated in the UI.

## Project structure

```
server.mjs            Zero-dependency HTTP server: static UI, /api/ask,
                      /api/watchlist, /api/tools, /api/health, /mcp
src/agent.mjs         Planner, tool registry + implementations, execution
                      trace, memo writers, guardrails, watchlist memory
src/coingecko.mjs     Server-side Analyst client + payload normalisation
src/demo-data.mjs     Invented demo pools/tokens (labelled demo mode)
public/               Chat UI with memo, trace and watchlist panels
docs/                 README screenshots, demo-narrated.mp4, demo.mp4, SCREENSHOTS.md
                      (capture record + how to recapture)
env.example           COINGECKO_API_KEY= (empty) + PORT
```

## Limitations

- The planner understands simple English/Indonesian phrasing for the five
  intents above; anything else returns a capability list instead of
  guessing. It is not an LLM (see architecture note).
- Each tool reads the first page (20 records) of its endpoint; very deep
  long-tail pools beyond that page are out of scope.
- Ticker resolution picks the first pool whose base-token symbol matches;
  copycat tokens with the same ticker exist, so due diligence by mint
  address is the unambiguous path.
- Risk flags are heuristics over pool data (liquidity depth, pool
  concentration, age, turnover, flow). They are not a safety audit and
  say nothing about a token's contract, team or holders.
- Watchlist memory is a local JSON file (`data/watchlist.json`,
  gitignored), per running server — no accounts or sync.
