// Usage: npm run analyze -w backend -- tx.json [--online]
// tx.json: { "chainId", "safe", "guard"?, "trustedDelegates"?, "trustedSpenders"?,
//            "tx": { "to", "value", "data", "operation", "nonce", ...gas fields optional } }
import { readFileSync } from "node:fs";
import { analyze, parseContext } from "./analyze";

const file = process.argv[2];
if (!file) {
  console.error("usage: npm run analyze -w backend -- <tx.json> [--online]");
  process.exit(2);
}
try {
  const input = JSON.parse(readFileSync(file, "utf8"));
  const report = await analyze(input.tx, parseContext(input), { online: process.argv.includes("--online") });
  console.log(JSON.stringify(report, null, 2));
} catch (e) {
  console.error(`error: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
