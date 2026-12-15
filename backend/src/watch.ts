// SignerShield watcher: polls the Safe Transaction Service and sends a Telegram alert for every new
// pending transaction. Usage: npm run watch -w backend   (reads ../.env)
import { Api } from "grammy";
import { createPublicClient, getAddress, http, isAddress, type Address } from "viem";
import { mainnet, sepolia } from "viem/chains";
import { fetchPending } from "./safeService";
import { createWatcher, viemChainReader } from "./watcher";

function need(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`missing ${name} in .env (see .env.example)`);
  return v;
}
const addrList = (name: string): Address[] =>
  (process.env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
    if (!isAddress(s)) throw new Error(`${name}: ${s} is not an address`);
    return getAddress(s);
  });

async function main() {
  const chain = process.env.CHAIN === "mainnet" ? mainnet : sepolia;
  const safeRaw = need("SAFE_ADDRESS");
  if (!isAddress(safeRaw)) throw new Error("SAFE_ADDRESS is not an address");
  const safe = getAddress(safeRaw);
  const apiKey = need("SAFE_API_KEY");
  const chatId = need("TELEGRAM_CHAT_ID");
  const telegram = new Api(need("TELEGRAM_BOT_TOKEN"));
  const pollMs = Math.max(5, Number(process.env.POLL_SECONDS ?? 15)) * 1000;
  const client = createPublicClient({ chain, transport: http(need(chain.id === 1 ? "MAINNET_RPC_URL" : "SEPOLIA_RPC_URL")) });

  const watcher = createWatcher(
    {
      chainId: chain.id, network: chain.name, safe,
      trustedDelegates: addrList("TRUSTED_DELEGATES"), trustedSpenders: addrList("TRUSTED_SPENDERS"),
      online: process.env.SIGNATURE_LOOKUP === "online",
    },
    {
      chain: viemChainReader(client, safe),
      fetchPending: (fromNonce) => fetchPending(chain.id, apiKey, safe, fromNonce),
      send: async (html) => {
        await telegram.sendMessage(chatId, html, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
      },
    },
  );

  console.log(`SignerShield watching ${safe} on ${chain.name} every ${pollMs / 1000}s`);
  await telegram.sendMessage(chatId, `🛡 SignerShield is now watching Safe <code>${safe}</code> on ${chain.name}.`, { parse_mode: "HTML" });
  for (;;) {
    try {
      const n = await watcher.tick();
      if (n) console.log(`${new Date().toISOString()} sent ${n} alert(s)`);
    } catch (e) {
      console.error(`${new Date().toISOString()} poll failed: ${e instanceof Error ? e.message : e}`); // keep watching
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
