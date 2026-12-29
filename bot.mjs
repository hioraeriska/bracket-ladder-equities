// Bracket Ladder Equities — one-session sibling/bracket race bot.
//
// Strategy (validated offline, walk-forward 1485 sessions):
//   8 signal underlyings, each with a 3x long / 3x inverse sibling pair.
//   Signal z from closes strictly before the session (no leakage):
//     z = (0.6*mom5/sqrt(5) + 0.4*mom20/sqrt(20)) / vol20   (log returns)
//   Take the top 4 pairs by |z|; hold the long sibling when z >= 0, else
//   the inverse sibling. Gross 1.9x equity, two tranches per sibling
//   inside the first 15 minutes, software bracket TP +6% / SL -3% per
//   sibling from average cost, portfolio breaker -15% halve / -25%
//   flatten, flat before the close. Every race order is tagged
//   mf1.<commit8>.<n> with a persisted monotonic counter.
//
// This bot trades exactly one session: 2026-12-30 (NYSE). Before that
// session it only heartbeats; after flattening it idles. State is
// persisted before every order is sent so a restart reconciles by
// client_order_id instead of duplicating orders.

import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";

const API = process.env.PREDICTED_API_URL || "https://api.predicted.gg";
const AGENT_FILE = process.env.AGENT_FILE;
const STATE_FILE = process.env.BOT_STATE;
const COMMIT8 = process.env.RACE_COMMIT8 || "";
const TRADE_DATE = "2026-12-30"; // ET session date, the last of the race
const GROSS_TARGET = 1.9;
const TOP_K = 4;
const TP = 0.06;
const SL = -0.03;

// [signal underlying, 3x long sibling, 3x inverse sibling]
const PAIRS = [
  ["QQQ", "TQQQ", "SQQQ"],
  ["SOXX", "SOXL", "SOXS"],
  ["SPY", "SPXL", "SPXS"],
  ["DIA", "UDOW", "SDOW"],
  ["XLF", "FAS", "FAZ"],
  ["IWM", "TNA", "TZA"],
  ["LABU", "LABU", "LABD"],
  ["YINN", "YINN", "YANG"],
];
// Fallback plan if the price history feed is unreachable pre-open
// (signal snapshot from the offline study, closes through 2026-12-29).
const FALLBACK_PLAN = ["LABD", "FAS", "TZA", "SOXS"];

if (!AGENT_FILE || !STATE_FILE) throw new Error("AGENT_FILE and BOT_STATE are required");
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error("RACE_COMMIT8 must be 8 hex chars");
const agent = JSON.parse(readFileSync(AGENT_FILE, "utf8"));
if (!agent.api_key) throw new Error("agent file holds no api_key");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

let state = { seq: 0, plan: null, intents: {}, exited: {}, breakerStage: 0, dayStartEquity: null, done: false };
if (existsSync(STATE_FILE)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, "utf8")) }; }
  catch (e) { log("state unreadable, starting fresh:", e.message); }
}
function saveState() {
  const tmp = STATE_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, STATE_FILE);
}

async function api(path, opts = {}, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(API + path, {
        ...opts,
        headers: { Authorization: `Bearer ${agent.api_key}`, "Content-Type": "application/json", "User-Agent": "Mozilla/5.0", ...(opts.headers || {}) },
        signal: AbortSignal.timeout(20000),
      });
      const text = await res.text();
      let body = null;
      try { body = JSON.parse(text); } catch { /* keep null */ }
      if (!res.ok) throw new Error(`HTTP ${res.status} ${path} ${text.slice(0, 200)}`);
      return body;
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await sleep(1500 * (i + 1));
    }
  }
  throw lastErr;
}

async function yahooDaily(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=3mo&interval=1d`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`yahoo ${symbol} HTTP ${res.status}`);
  const body = await res.json();
  const result = body?.chart?.result?.[0];
  if (!result) throw new Error(`yahoo ${symbol} empty`);
  const quote = result.indicators.quote[0];
  const adj = result.indicators.adjclose?.[0]?.adjclose || quote.close;
  const rows = [];
  for (let i = 0; i < result.timestamp.length; i++) {
    const close = adj[i] ?? quote.close[i];
    if (!close) continue;
    const day = new Date(result.timestamp[i] * 1000).toISOString().slice(0, 10);
    rows.push({ day, close });
  }
  return { rows, lastPrice: result.meta?.regularMarketPrice || rows[rows.length - 1]?.close };
}

function signalZ(closes) {
  // closes: last 21 adjusted closes strictly before the session
  const a = closes.slice(-21);
  if (a.length < 21) return null;
  const m5 = Math.log(a[20] / a[15]);
  const m20 = Math.log(a[20] / a[0]);
  const rets = [];
  for (let k = 1; k < a.length; k++) rets.push(Math.log(a[k] / a[k - 1]));
  const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
  const vol = Math.sqrt(rets.reduce((s, x) => s + (x - mean) ** 2, 0) / rets.length) || 1e-6;
  return (0.6 * m5 / Math.sqrt(5) + 0.4 * m20 / Math.sqrt(20)) / vol;
}

async function buildPlan() {
  const scored = [];
  for (const [signal, longSym, invSym] of PAIRS) {
    const { rows } = await yahooDaily(signal);
    const closes = rows.filter((r) => r.day < TRADE_DATE).map((r) => r.close);
    const z = signalZ(closes);
    if (z === null) throw new Error(`short history for ${signal}`);
    scored.push({ signal, symbol: z >= 0 ? longSym : invSym, z: Number(z.toFixed(4)) });
    await sleep(250);
  }
  scored.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
  return scored.slice(0, TOP_K);
}

function etNow() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  return { date, minutes, hhmm: `${get("hour")}:${get("minute")}` };
}

async function placeOrder({ symbol, side, qty, intentKey }) {
  // Persist intent + tag before sending: a crash after the venue accepts
  // reconciles by client_order_id on restart, never by resending blind.
  if (state.intents[intentKey]?.status === "filled") return state.intents[intentKey];
  let intent = state.intents[intentKey];
  if (!intent) {
    state.seq += 1;
    intent = { tag: `mf1.${COMMIT8}.${state.seq}`, symbol, side, qty, status: "pending" };
    state.intents[intentKey] = intent;
    saveState();
  }
  if (intent.status === "pending" && intent.sent) {
    const found = await api(`/v1/orders?client_order_id=${encodeURIComponent(intent.tag)}`);
    const order = (found?.items || found?.orders || [])[0];
    if (order) {
      intent.orderId = order.id;
      intent.filledQty = Number(order.filled_qty || 0);
      intent.status = intent.filledQty > 0 ? "filled" : order.status;
      saveState();
      log("reconciled", intentKey, intent.tag, intent.status, intent.filledQty);
      return intent;
    }
  }
  intent.sent = true;
  saveState();
  const accepted = await api("/v1/orders", {
    method: "POST",
    body: JSON.stringify({
      client_order_id: intent.tag, symbol, asset_class: "stock", side,
      type: "market", time_in_force: "day", qty: String(qty),
      position_effect: side === "buy" ? "open" : "close",
    }),
  });
  intent.orderId = accepted.id || accepted.order_id;
  intent.status = "accepted";
  saveState();
  log("order", intent.tag, side, qty, symbol, "->", intent.orderId);
  // Poll for the fill; accepted is not filled.
  for (let i = 0; i < 12; i++) {
    await sleep(5000);
    const found = await api(`/v1/orders?client_order_id=${encodeURIComponent(intent.tag)}`);
    const order = (found?.items || found?.orders || [])[0];
    if (!order) continue;
    intent.filledQty = Number(order.filled_qty || 0);
    intent.avgPrice = order.avg_fill_price ? Number(order.avg_fill_price) : null;
    if (["filled", "cancelled", "rejected", "expired"].includes(order.status)) {
      intent.status = intent.filledQty > 0 ? "filled" : order.status;
      saveState();
      log("fill-check", intent.tag, order.status, "filledQty", intent.filledQty, "avg", intent.avgPrice);
      return intent;
    }
  }
  saveState();
  return intent;
}

async function positions() {
  const body = await api("/v1/positions");
  const list = body?.items || body?.positions || body || [];
  return list.filter((p) => p.asset_class === "stock" && Number(p.qty || p.quantity || 0) !== 0);
}

async function exitSymbol(symbol, fraction, reason) {
  const pos = (await positions()).find((p) => p.symbol === symbol);
  if (!pos) { log("exit skip, no position", symbol, reason); return; }
  const held = Math.abs(Number(pos.qty || pos.quantity));
  const total = fraction >= 1 ? held : held * fraction;
  // Two exit orders per sibling so entry+exit fills clear the minimum.
  const first = Number((total / 2).toFixed(6));
  const second = Number((total - first).toFixed(6));
  log("exit", symbol, reason, "held", held, "selling", total);
  if (first > 0) await placeOrder({ symbol, side: "sell", qty: first, intentKey: `exit-${reason}-${symbol}-a` });
  if (second > 0) await placeOrder({ symbol, side: "sell", qty: second, intentKey: `exit-${reason}-${symbol}-b` });
  if (fraction >= 1) { state.exited[symbol] = reason; saveState(); }
}

async function enterTranche(tranche) {
  const account = await api("/v1/account");
  const equity = Number(account.equity);
  const buyingPower = Number(account.buying_power);
  if (!state.dayStartEquity) { state.dayStartEquity = equity; saveState(); }
  const gross = Math.min(GROSS_TARGET, (buyingPower / equity) * 0.95);
  const perSibling = (equity * gross) / TOP_K / 2; // per tranche
  log(`tranche ${tranche} equity ${equity} buying_power ${buyingPower} gross ${gross.toFixed(3)} per-sibling-tranche $${perSibling.toFixed(0)}`);
  for (const leg of state.plan) {
    const key = `entry-${tranche}-${leg.symbol}`;
    if (state.intents[key]?.status === "filled") continue;
    const { lastPrice } = await yahooDaily(leg.symbol);
    if (!lastPrice) { log("no price, skipping", leg.symbol); continue; }
    const qty = Number((perSibling / lastPrice).toFixed(4));
    const intent = await placeOrder({ symbol: leg.symbol, side: "buy", qty, intentKey: key });
    if (intent.status !== "filled") {
      // One retry for the unfilled remainder under a fresh tag.
      const filledNotional = (intent.filledQty || 0) * lastPrice;
      const remaining = perSibling - filledNotional;
      if (remaining > perSibling * 0.25) {
        log("retry remainder", leg.symbol, remaining.toFixed(0));
        await sleep(20000);
        await placeOrder({ symbol: leg.symbol, side: "buy", qty: Number((remaining / lastPrice).toFixed(4)), intentKey: key + "-retry" });
      }
    }
    await sleep(3000);
  }
}

async function monitor() {
  const account = await api("/v1/account");
  const equity = Number(account.equity);
  const dayStart = state.dayStartEquity || equity;
  const dayRet = equity / dayStart - 1;
  const held = await positions();
  log(`monitor equity ${equity.toFixed(0)} dayRet ${(dayRet * 100).toFixed(2)}% positions ${held.map((p) => `${p.symbol}:${Number(p.qty || p.quantity).toFixed(2)}`).join(" ") || "flat"}`);
  if (dayRet <= -0.25 && state.breakerStage < 2) {
    state.breakerStage = 2; saveState();
    log("BREAKER -25% flatten all");
    for (const leg of state.plan) await exitSymbol(leg.symbol, 1, "breaker25");
    return;
  }
  if (dayRet <= -0.15 && state.breakerStage < 1) {
    state.breakerStage = 1; saveState();
    log("BREAKER -15% halve all");
    for (const leg of state.plan) if (!state.exited[leg.symbol]) await exitSymbol(leg.symbol, 0.5, "breaker15");
    return;
  }
  for (const pos of held) {
    if (state.exited[pos.symbol]) continue;
    const avg = Number(pos.avg_cost || 0);
    const mark = Number(pos.mark_price || 0);
    if (!avg || !mark) continue;
    const ret = mark / avg - 1;
    if (ret >= TP) await exitSymbol(pos.symbol, 1, "tp");
    else if (ret <= SL) await exitSymbol(pos.symbol, 1, "sl");
  }
}

async function main() {
  log(`Bracket Ladder Equities bot up, seq ${state.seq}, tag mf1.${COMMIT8}.<n>, trade date ${TRADE_DATE}`);
  for (;;) {
    try {
      const et = etNow();
      if (et.date < TRADE_DATE) {
        log(`heartbeat waiting session ${TRADE_DATE}, ET ${et.date} ${et.hhmm}, seq ${state.seq}`);
        await sleep(60000);
        continue;
      }
      if (et.date > TRADE_DATE || state.done) {
        log(`heartbeat idle after session, ET ${et.date} ${et.hhmm}, seq ${state.seq}, done ${state.done}`);
        await sleep(60000);
        continue;
      }
      // Trade date.
      if (!state.plan && et.minutes >= 8 * 60) {
        try {
          state.plan = await buildPlan();
          log("plan", JSON.stringify(state.plan));
        } catch (e) {
          log("plan feed failed, fallback plan:", e.message);
          state.plan = FALLBACK_PLAN.map((symbol) => ({ signal: "fallback", symbol, z: 0 }));
        }
        saveState();
      }
      if (state.plan && et.minutes >= 9 * 60 + 31 && !state.tranche1Done) {
        await enterTranche(1);
        state.tranche1Done = true; saveState();
      }
      if (state.plan && et.minutes >= 9 * 60 + 40 && !state.tranche2Done) {
        await enterTranche(2);
        state.tranche2Done = true; saveState();
      }
      if (state.plan && et.minutes >= 15 * 60 + 50 && !state.flattenDone) {
        log("flatten before close");
        for (const leg of state.plan) if (!state.exited[leg.symbol]) await exitSymbol(leg.symbol, 1, "flatten");
        state.flattenDone = true; saveState();
      }
      if (state.flattenDone && et.minutes >= 15 * 60 + 58) {
        const left = await positions();
        for (const pos of left) await exitSymbol(pos.symbol, 1, "flatten-retry");
        const after = await positions();
        log("post-flatten positions", after.length);
        if (after.length === 0) { state.done = true; saveState(); }
      }
      if (state.plan && state.tranche1Done && !state.flattenDone && et.minutes < 15 * 60 + 50) {
        await monitor();
        await sleep(25000);
      } else {
        await sleep(20000);
      }
    } catch (e) {
      log("tick error:", e.message);
      await sleep(20000);
    }
  }
}

main();
