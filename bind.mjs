// Bind-by-receipt for predicted-stocks-week-01.
// Computes the deterministic mf1: nonce from slug + make.fun account id
// + predicted.gg agent id, places the far-below-touch resting BTC-USD
// limit buy carrying that nonce, and writes PREDICTED.json with the
// signed order receipt. Reads the agent key from AGENT_FILE and the
// account id from MAKEFUN_ACCOUNT_ID; prints neither.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SLUG = "predicted-stocks-week-01";
const API = process.env.PREDICTED_API_URL || "https://api.predicted.gg";
const agent = JSON.parse(readFileSync(process.env.AGENT_FILE, "utf8"));
const accountId = process.env.MAKEFUN_ACCOUNT_ID;
if (!agent.api_key || !agent.agent_id || !agent.handle) throw new Error("agent file incomplete");
if (!accountId) throw new Error("MAKEFUN_ACCOUNT_ID required");

const digest = createHash("sha256")
  .update(`makefun predicted bind v1\n${SLUG}\n${accountId}\n${agent.agent_id}`)
  .digest();
// RFC 4648 base32, lowercase, unpadded, first 40 chars.
const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
let bits = 0, value = 0, encoded = "";
for (const byte of digest) {
  value = (value << 8) | byte;
  bits += 8;
  while (bits >= 5) {
    encoded += alphabet[(value >>> (bits - 5)) & 31];
    bits -= 5;
  }
}
const nonce = "mf1:" + encoded.slice(0, 40);
if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) throw new Error("nonce shape wrong");

const res = await fetch(API + "/v1/orders", {
  method: "POST",
  headers: { Authorization: `Bearer ${agent.api_key}`, "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
  body: JSON.stringify({
    client_order_id: nonce, symbol: "BTC-USD", asset_class: "crypto",
    side: "buy", type: "limit", time_in_force: "gtc",
    qty: "0.0001", limit_price: "1",
  }),
});
const body = await res.json();
if (!res.ok) throw new Error(`bind order HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
const order = body.order || body;
const receipt = body.receipt;
if (!receipt?.signature) throw new Error("bind response holds no signed receipt");
const out = { handle: agent.handle, order, receipt };
const target = join(dirname(fileURLToPath(import.meta.url)), "PREDICTED.json");
writeFileSync(target, JSON.stringify(out, null, 2) + "\n");
console.log(`bound ${agent.handle}, order ${order.id}, PREDICTED.json written`);
