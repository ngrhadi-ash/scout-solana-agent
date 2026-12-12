// Scout — Solana long-tail research agent. Zero-dependency Node.js server.
//
//   node server.mjs        (or: npm start)
//
// With COINGECKO_API_KEY set (in .env or the environment) the agent uses
// live CoinGecko Analyst onchain data. Without a key it runs on clearly
// labelled invented demo data so it can be demoed and screenshotted.
//
// The API key is only ever read here, server-side. The browser talks to
// this server's /api/* endpoints and never sees the key. The agent is
// read-only: it never trades or signs anything.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { CoinGeckoError, hasApiKey } from "./src/coingecko.mjs";
import {
  TOOLS,
  askAgent,
  loadWatchlist,
  mode,
  runTool,
  watchlistAdd,
  watchlistRemove,
} from "./src/agent.mjs";

// Built-in .env loading (Node >= 20.12). A missing .env is fine: demo mode.
try {
  process.loadEnvFile(new URL(".env", import.meta.url));
} catch {
  /* no .env file — environment variables / demo mode */
}

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");
const PORT = Number(process.env.PORT) || 3000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64_000) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function agentError(res, err) {
  const message =
    err instanceof CoinGeckoError
      ? err.message
      : "Unexpected error while running the agent. Please try again.";
  return sendJson(res, 502, { error: message, mode: mode() });
}

async function handleAsk(req, res) {
  const body = await readJsonBody(req);
  const question = String(body.question ?? "").trim();
  if (!question) return sendJson(res, 400, { error: "Ask a question first." });
  try {
    return sendJson(res, 200, await askAgent(question));
  } catch (err) {
    return agentError(res, err);
  }
}

async function handleWatchlist(req, res) {
  if (req.method === "GET") {
    return sendJson(res, 200, { mode: mode(), watchlist: await loadWatchlist() });
  }
  const body = await readJsonBody(req);
  const ticker = body.ticker ? String(body.ticker).toUpperCase() : null;
  const address = body.address ? String(body.address) : null;
  try {
    if (body.action === "add" && (ticker || address)) {
      const list = await watchlistAdd({
        ticker,
        address,
        label: ticker ?? `${address.slice(0, 6)}…${address.slice(-4)}`,
      });
      return sendJson(res, 200, { mode: mode(), watchlist: list });
    }
    if (body.action === "remove" && (ticker || address)) {
      const list = await watchlistRemove(address ?? ticker);
      return sendJson(res, 200, { mode: mode(), watchlist: list });
    }
    if (body.action === "check") {
      return sendJson(res, 200, await runTool("watchlist_check", {}));
    }
    return sendJson(res, 400, { error: "Unknown watchlist action." });
  } catch (err) {
    return agentError(res, err);
  }
}

// Minimal MCP-like JSON-RPC surface so other agents/tools can discover and
// call Scout's tools: methods `tools/list`, `tools/call` and `ping`.
async function handleMcp(req, res) {
  const body = await readJsonBody(req);
  const id = body.id ?? null;
  const reply = (result) => sendJson(res, 200, { jsonrpc: "2.0", id, result });
  const fail = (code, message) =>
    sendJson(res, 200, { jsonrpc: "2.0", id, error: { code, message } });

  if (body.method === "ping") return reply({ ok: true, mode: mode() });
  if (body.method === "tools/list") return reply({ tools: TOOLS });
  if (body.method === "tools/call") {
    const name = body.params?.name;
    const args = body.params?.arguments ?? {};
    if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
    try {
      const result = await runTool(name, args);
      return reply({
        content: [{ type: "text", text: JSON.stringify(result.memo) }],
        structuredContent: result,
        isError: false,
      });
    } catch (err) {
      return reply({
        content: [
          {
            type: "text",
            text: err instanceof CoinGeckoError ? err.message : "Tool call failed.",
          },
        ],
        isError: true,
      });
    }
  }
  return fail(-32601, `Method not found: ${body.method}`);
}

async function serveStatic(pathname, res) {
  const relative = pathname === "/" ? "index.html" : pathname.slice(1);
  const filePath = normalize(join(PUBLIC_DIR, relative));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { "content-type": "text/plain" });
    return res.end("Forbidden");
  }
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      "content-type": MIME[extname(filePath)] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname === "/api/health" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, mode: mode(), time: new Date().toISOString() });
    }
    if (url.pathname === "/api/tools" && req.method === "GET") {
      return sendJson(res, 200, { mode: mode(), tools: TOOLS });
    }
    if (url.pathname === "/api/ask" && req.method === "POST") return await handleAsk(req, res);
    if (url.pathname === "/api/watchlist") return await handleWatchlist(req, res);
    if (url.pathname === "/mcp" && req.method === "POST") return await handleMcp(req, res);
    if (url.pathname.startsWith("/api/") || url.pathname === "/mcp") {
      return sendJson(res, 404, { error: "Unknown API endpoint" });
    }
    if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed" });
    return await serveStatic(url.pathname, res);
  } catch (err) {
    console.error(err);
    return sendJson(res, 500, { error: "Internal server error" });
  }
});

server.listen(PORT, () => {
  console.log(`Scout research agent running at http://localhost:${PORT}`);
  console.log(
    hasApiKey()
      ? "Mode: LIVE — CoinGecko Analyst onchain data (key read server-side from environment)"
      : "Mode: DEMO — no COINGECKO_API_KEY set, serving clearly labelled sample data",
  );
});
