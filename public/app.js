// Scout UI: chat thread with research memos, live execution trace, and
// the agent's local watchlist memory. All data comes from this app's own
// /api endpoints — the CoinGecko key never reaches the browser.

const $ = (id) => document.getElementById(id);
const thread = $("thread");

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);

const fmtUsd = (v) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  const abs = Math.abs(v);
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  if (abs >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toPrecision(3)}`;
};
const fmtPct = (v) =>
  v === null || v === undefined || !Number.isFinite(v)
    ? "n/a"
    : `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;

function addUserMessage(text) {
  const el = document.createElement("article");
  el.className = "msg user";
  el.innerHTML = `<p class="who">You</p><p>${esc(text)}</p>`;
  thread.appendChild(el);
  el.scrollIntoView({ behavior: "smooth", block: "end" });
}

function renderMemo(result) {
  const memo = result.memo;
  const sections = (memo.sections ?? [])
    .map(
      (s) => `<h4>${esc(s.heading)}</h4><ul>${s.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`,
    )
    .join("");
  const items = (memo.items ?? []).length
    ? `<div class="items">${memo.items
        .map(
          (i) => `<div class="item">
            <strong>${esc(i.name)}</strong>
            <div class="row"><span>DEX</span><b>${esc(i.dex ?? "?")}</b></div>
            <div class="row"><span>Liquidity</span><b>${fmtUsd(i.liquidityUsd)}</b></div>
            <div class="row"><span>24h volume</span><b>${fmtUsd(i.volume24hUsd)}</b></div>
            <div class="row"><span>24h change</span><b>${fmtPct(i.change24hPct)}</b></div>
            ${i.solscanUrl ? `<a href="${esc(i.solscanUrl)}" target="_blank" rel="noreferrer">View pool on Solscan</a><br/>` : ""}
            ${i.symbol ? `<button type="button" data-watch="${esc(i.symbol)}">Watch ${esc(i.symbol)}</button>` : ""}
          </div>`,
        )
        .join("")}</div>`
    : "";
  const sources = (memo.sources ?? []).length
    ? `<div class="sources"><strong>Sources</strong><ul>${memo.sources
        .map(
          (s) =>
            `<li><code>${esc(s.endpoint)}</code> · ${esc(s.records)} record(s) · fetched ${esc(s.fetchedAt)}</li>`,
        )
        .join("")}</ul></div>`
    : "";
  const el = document.createElement("article");
  el.className = "msg agent memo";
  el.innerHTML = `
    <p class="who">Scout · ${esc(result.intent)} · ${esc(result.mode)} mode</p>
    <h3>${esc(memo.title)}</h3>
    <p>${esc(memo.summary)}</p>
    ${sections}${items}${sources}
    <p class="guardrail-note">${esc(memo.guardrailNote ?? "")}</p>`;
  thread.appendChild(el);
  el.scrollIntoView({ behavior: "smooth", block: "end" });
  el.querySelectorAll("[data-watch]").forEach((btn) =>
    btn.addEventListener("click", () => watchToken(btn.dataset.watch)),
  );
}

function renderTrace(trace) {
  $("trace").innerHTML = (trace ?? [])
    .map((t) => {
      const meta = [
        t.params && Object.keys(t.params).length ? JSON.stringify(t.params) : null,
        t.records !== null && t.records !== undefined ? `${t.records} record(s)` : null,
        t.durationMs !== undefined ? `${t.durationMs}ms` : null,
        t.detail ?? null,
      ]
        .filter(Boolean)
        .join(" · ");
      return `<li><span class="step ${t.status === "error" ? "err" : ""}">${esc(t.step)}</span>
        <span class="meta">${esc(meta)}</span></li>`;
    })
    .join("");
}

function renderWatchlist(list) {
  $("watchlist").innerHTML = list?.length
    ? list
        .map(
          (w) => `<li><span>${esc(w.label)}</span>
            <button type="button" data-remove="${esc(w.ticker ?? w.address)}">remove</button></li>`,
        )
        .join("")
    : `<li class="empty">Nothing watched yet.</li>`;
  $("watchlist").querySelectorAll("[data-remove]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const res = await fetch("/api/watchlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "remove", ticker: btn.dataset.remove }),
      });
      renderWatchlist((await res.json()).watchlist);
    }),
  );
}

function setMode(mode) {
  const badge = $("modeBadge");
  badge.textContent = mode === "live" ? "● Live · CoinGecko" : "● Demo mode";
  badge.classList.toggle("demo", mode !== "live");
  $("demoBanner").hidden = mode === "live";
}

async function ask(question) {
  addUserMessage(question);
  $("askBtn").disabled = true;
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Request failed");
    setMode(data.mode);
    renderTrace(data.trace);
    renderMemo(data);
    renderWatchlist(data.watchlist);
  } catch (err) {
    renderMemo({
      intent: "error",
      mode: "—",
      memo: { title: "Something went wrong", summary: err.message, sections: [], items: [], sources: [] },
    });
  } finally {
    $("askBtn").disabled = false;
  }
}

async function watchToken(value) {
  const isAddress = value.length >= 32;
  const res = await fetch("/api/watchlist", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      isAddress ? { action: "add", address: value } : { action: "add", ticker: value },
    ),
  });
  renderWatchlist((await res.json()).watchlist);
}

$("askForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("question").value.trim();
  if (!q) return;
  $("question").value = "";
  ask(q);
});
$("chips").addEventListener("click", (e) => {
  const q = e.target.closest("[data-q]")?.dataset.q;
  if (q) ask(q);
});
$("watchForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("watchInput").value.trim();
  if (!v) return;
  $("watchInput").value = "";
  watchToken(v);
});
$("checkWatch").addEventListener("click", () => ask("Check my watchlist"));

// Deep links for screenshots/demo: ?ask=daily-brief | new-pools | due-diligence
const presets = {
  "daily-brief": "Daily brief",
  "new-pools": "Scout new pools with at least $5k liquidity",
  "due-diligence": "Due diligence on BONK",
  "why-move": "Why did BONK move?",
};
(async () => {
  const health = await (await fetch("/api/health")).json();
  setMode(health.mode);
  const { watchlist } = await (await fetch("/api/watchlist")).json();
  renderWatchlist(watchlist);
  const preset = presets[new URLSearchParams(location.search).get("ask")];
  if (preset) ask(preset);
})();
