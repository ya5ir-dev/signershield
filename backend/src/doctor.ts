// Checks the Sepolia setup in ../.env against the real services, without printing any secret.
// Also copies ../.env to ../contracts/.env (Foundry reads that one), so only the root file is edited.
// Usage: npm run doctor -w backend
import { copyFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Api } from "grammy";
import { createPublicClient, formatEther, getAddress, http, isAddress, isHex, parseAbi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { fetchPending } from "./safeService";

const env = (k: string) => process.env[k]?.trim() ?? "";
let problems = 0;
const ok = (s: string) => console.log(`  ✓ ${s}`);
const bad = (s: string) => { problems++; console.log(`  ✗ ${s}`); };
const todo = (s: string) => { problems++; console.log(`  … ${s}`); };
const errMsg = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0] : String(e));
const SAFE_ABI = parseAbi(["function getOwners() view returns (address[])", "function getThreshold() view returns (uint256)"]);

const key = (k: string, raw: string) => {
  if (!isHex(raw) || raw.length !== 66) { bad(`${k}: not a 32-byte hex private key`); return null; }
  return privateKeyToAccount(raw as Hex);
};

async function main() {
  const root = join(import.meta.dirname, "..", "..");
  const [src, dst] = [join(root, ".env"), join(root, "contracts", ".env")];
  // Never overwrite edits someone made directly in contracts/.env.
  if (existsSync(dst) && statSync(dst).mtimeMs > statSync(src).mtimeMs && readFileSync(dst, "utf8") !== readFileSync(src, "utf8")) {
    console.log("contracts/.env was edited after .env, so it was NOT overwritten. Move those values into .env, then delete contracts/.env.\n");
  } else {
    copyFileSync(src, dst);
    console.log("Synced .env -> contracts/.env\n");
  }

  console.log("Chain");
  const rpc = env("SEPOLIA_RPC_URL");
  let client: ReturnType<typeof createPublicClient> | null = null;
  if (!rpc) todo("SEPOLIA_RPC_URL: empty");
  else {
    try {
      const c = createPublicClient({ chain: sepolia, transport: http(rpc, { timeout: 10_000 }) });
      const id = await c.getChainId();
      if (id !== sepolia.id) bad(`SEPOLIA_RPC_URL: points at chain ${id}, not Sepolia (${sepolia.id})`);
      else { client = c; ok(`SEPOLIA_RPC_URL reaches Sepolia (block ${await c.getBlockNumber()})`); }
    } catch (e) { bad(`SEPOLIA_RPC_URL: ${errMsg(e)}`); }
  }

  console.log("\nWallets (test keys)");
  const deployer = env("DEPLOYER_PK") ? key("DEPLOYER_PK", env("DEPLOYER_PK")) : (todo("DEPLOYER_PK: empty"), null);
  const ownerKeys = env("OWNER_PKS").split(",").map((s) => s.trim()).filter(Boolean);
  const owners = ownerKeys.map((k, i) => key(`OWNER_PKS[${i}]`, k)).filter((a) => a !== null);
  if (deployer) {
    const bal = client ? await client.getBalance({ address: deployer.address }) : null;
    if (bal === null) ok(`deployer ${deployer.address} (balance unchecked: no RPC)`);
    else if (bal === 0n) todo(`deployer ${deployer.address} has 0 ETH: send it Sepolia test ETH from a faucet`);
    else ok(`deployer ${deployer.address} has ${formatEther(bal)} ETH`);
  }
  if (owners.length) ok(`OWNER_PKS: ${owners.length} key(s): ${owners.map((o) => o.address).join(", ")}`);
  else todo("OWNER_PKS: empty (fine if owners will sign in the Safe app instead)");

  console.log("\nSafe");
  const safeRaw = env("SAFE_ADDRESS");
  const safe = isAddress(safeRaw) ? getAddress(safeRaw) : null;
  if (!safeRaw) todo("SAFE_ADDRESS: empty: create a Safe on app.safe.global (Sepolia), see demo/RUNBOOK.md step 2");
  else if (!safe) bad("SAFE_ADDRESS: not an address");
  else if (client) {
    try {
      if (!(await client.getCode({ address: safe }))) bad(`SAFE_ADDRESS: no contract at ${safe} on Sepolia`);
      else {
        const onchain = await client.readContract({ address: safe, abi: SAFE_ABI, functionName: "getOwners" });
        const threshold = await client.readContract({ address: safe, abi: SAFE_ABI, functionName: "getThreshold" });
        ok(`Safe ${safe}: ${threshold} of ${onchain.length} owners`);
        const notOwner = owners.filter((o) => !onchain.includes(o.address));
        if (notOwner.length) bad(`these OWNER_PKS are not owners of the Safe: ${notOwner.map((o) => o.address).join(", ")}`);
        else if (owners.length && BigInt(owners.length) < threshold) bad(`OWNER_PKS has ${owners.length} key(s), the Safe needs ${threshold}`);
      }
    } catch (e) { bad(`SAFE_ADDRESS: ${errMsg(e)}`); }
  }
  for (const d of env("TRUSTED_DELEGATES").split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!isAddress(d)) bad(`TRUSTED_DELEGATES: ${d} is not an address`);
    else if (client) (await client.getCode({ address: d })) ? ok(`TRUSTED_DELEGATES: ${d} is a contract on Sepolia`) : bad(`TRUSTED_DELEGATES: no contract at ${d}`);
  }

  console.log("\nSafe Transaction Service");
  const apiKey = env("SAFE_API_KEY");
  if (!apiKey) todo("SAFE_API_KEY: empty: get a free key at https://developer.safe.global");
  else if (!safe) todo("SAFE_API_KEY: set, checked once SAFE_ADDRESS is set");
  else {
    try {
      const pending = await fetchPending(sepolia.id, apiKey, safe, 0n);
      ok(`SAFE_API_KEY works (${pending.length} pending tx(s) for this Safe)`);
    } catch (e) { bad(`SAFE_API_KEY: ${errMsg(e)}`); }
  }

  console.log("\nTelegram");
  const token = env("TELEGRAM_BOT_TOKEN");
  if (!token) todo("TELEGRAM_BOT_TOKEN: empty: create a bot with @BotFather (/newbot)");
  else {
    try {
      const api = new Api(token);
      const me = await api.getMe();
      ok(`bot @${me.username} reachable`);
      const chatId = env("TELEGRAM_CHAT_ID");
      if (!chatId) {
        const chats = new Map<number, string>();
        for (const u of await api.getUpdates({ limit: 100 })) {
          const c = u.message?.chat ?? u.my_chat_member?.chat;
          if (c) chats.set(c.id, "title" in c && c.title ? c.title : ("username" in c && c.username ? `@${c.username}` : "private chat"));
        }
        if (chats.size) todo(`TELEGRAM_CHAT_ID: empty. Chats that messaged @${me.username}: ${[...chats].map(([id, n]) => `${id} (${n})`).join(", ")}`);
        else todo(`TELEGRAM_CHAT_ID: empty. Send any message to @${me.username} in Telegram, then run this again to see your chat id`);
      } else if (process.argv.includes("--send-test")) {
        await api.sendMessage(chatId, "SignerShield: test message, alerts will arrive here.");
        ok(`test message sent to chat ${chatId}`);
      } else {
        const chat = await api.getChat(chatId);
        ok(`chat ${chatId} reachable (${chat.type}); add --send-test to send a test message`);
      }
    } catch (e) { bad(`Telegram: ${errMsg(e).replace(token, "<token>")}`); }
  }

  console.log(problems ? `\n${problems} item(s) to fix or fill in.` : "\nAll set.");
  process.exitCode = problems ? 1 : 0;
}

main().catch((e) => { console.error(errMsg(e)); process.exit(1); });
