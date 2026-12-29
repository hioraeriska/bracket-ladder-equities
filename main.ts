// Bracket Ladder Equities — sandbox entrypoint.
// Copies the bind receipt PREDICTED.json to the output directory.
// The live bot (bot.mjs) runs outside the sandbox on predicted.gg.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "PREDICTED.json");
const parsed = JSON.parse(readFileSync(source, "utf8"));
if (!parsed || typeof parsed.handle !== "string" || !parsed.order || !parsed.receipt) {
  throw new Error("PREDICTED.json must hold handle, order and receipt");
}
const nonce = parsed.order.client_order_id;
if (typeof nonce !== "string" || !/^mf1:[a-z2-7]{40}$/.test(nonce)) {
  throw new Error("PREDICTED.json bind nonce has the wrong shape");
}
if (typeof parsed.receipt.signature !== "string" || parsed.receipt.signature.length === 0) {
  throw new Error("PREDICTED.json receipt is unsigned");
}
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
mkdirSync(outDir, { recursive: true });
copyFileSync(source, join(outDir, "PREDICTED.json"));
console.log(`bound agent ${parsed.handle} copied to output`);
