# Sepolia runbook

End-to-end on a public test network: a real Safe, the guard attached, alerts in Telegram, the dashboard
showing the queue. **Test keys and test ETH only.** Never attach the guard to a Safe that holds real funds.

## 1. What you need (one-time)

| Item | Where | Goes in |
|---|---|---|
| Sepolia RPC URL | any provider's free tier (Alchemy, Infura, …) or a public endpoint | `SEPOLIA_RPC_URL`, web `RPC_URL` |
| 2–3 **fresh** test wallets | MetaMask "Add account", or `cast wallet new` | they become the Safe's owners |
| Sepolia test ETH | a Sepolia faucet, to the deployer wallet | (gas only) |
| Safe API key | https://developer.safe.global (free) | `SAFE_API_KEY` |
| Telegram bot token | chat with `@BotFather` → `/newbot` | `TELEGRAM_BOT_TOKEN` |
| Telegram chat id | send your bot a message, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` and read `chat.id` | `TELEGRAM_CHAT_ID` |

Put everything in the root `.env` only, then check it:

```powershell
npm run doctor -w backend               # tests each value against the real service, never prints secrets
npm run doctor -w backend -- --send-test   # also sends one test message to your Telegram chat
```

It copies `.env` to `contracts/.env` (where Foundry looks), and when `TELEGRAM_CHAT_ID` is empty it
lists the chat ids that have messaged your bot.

Fresh wallets matter: their private keys end up in `.env` files on disk. Never reuse a wallet that has
ever held real funds.

## 2. Create a test Safe

1. Open https://app.safe.global, switch the network to **Sepolia**, and create a Safe with your 2–3 test
   owners and a threshold of 2.
2. Send it a little test ETH.
3. Copy its address into `SAFE_ADDRESS`.

## 3. Deploy and attach the guard

In the root `.env` fill in `SEPOLIA_RPC_URL`, `DEPLOYER_PK`, `SAFE_ADDRESS`, then:

- `GUARD_DELAY`: `86400` (24h) for real use, `300` to try things out quickly.
- `TRUSTED_DELEGATES`: Safe's **MultiSendCallOnly v1.4.1** on Sepolia, so the Safe app's batches still
  work. The canonical address is `0x9641d764fc13c8B624c04430C7356C1C7C8102e2`. Check it against
  https://github.com/safe-global/safe-deployments (`src/assets/v1.4.1/multi_send_call_only.json`) before
  using it; the script also refuses addresses without code.
- `OWNER_PKS`: enough owner test keys to meet the threshold (comma-separated). Leave it empty to only
  deploy and get the Safe transactions printed, then submit them in the Safe app yourself, in the
  order printed.

```powershell
cd contracts
forge script script/DeployGuard.s.sol --rpc-url $env:SEPOLIA_RPC_URL --broadcast
```

Note the guard address and the block number it printed (or look the deploy tx up on
https://sepolia.etherscan.io). In the Safe app, Settings → Setup should now show the guard.

## 4. Alerts

Fill in the watcher part of the root `.env` (`SAFE_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
`SEPOLIA_RPC_URL`, `SAFE_ADDRESS`, `TRUSTED_DELEGATES`), then:

```powershell
npm run watch -w backend
```

Propose any transaction in the Safe app (no need to execute it). Within ~15 s Telegram shows what it
really does, its risk, what the guard will do, and the hash to compare on your wallet.

## 5. Dashboard

Create `web/.env.local`:

```
NEXT_PUBLIC_CHAIN_ID=11155111
NEXT_PUBLIC_RPC_URL=<your Sepolia RPC URL>
RPC_URL=<your Sepolia RPC URL>
SAFE_ADDRESS=<your Safe>
SAFE_API_KEY=<your Safe API key>
TRUSTED_DELEGATES=0x9641d764fc13c8B624c04430C7356C1C7C8102e2
SCHEDULE_FROM_BLOCK=<the block the guard was deployed in>
WATCHED_CONTRACTS=
```

`SCHEDULE_FROM_BLOCK` is needed on public networks: providers limit how many blocks one log query may
cover. `NEXT_PUBLIC_RPC_URL` is visible to the browser, so use a key you don't mind exposing (or a
public endpoint). `SAFE_API_KEY` stays on the server.

```powershell
npm run dev -w web      # http://localhost:3000
```

Connect MetaMask with an owner account to Schedule or Veto.

## 6. Try the full flow

1. In the Safe app, propose something high-risk, for example Settings → change the threshold to 1.
2. Telegram: a HIGH alert ("Changes how many owner approvals are needed"), guard: will be delayed.
3. Collect signatures and try to execute it: the Safe app's simulation fails with `NotScheduled`.
4. Dashboard: the tx is in the queue with **Schedule**. Click it (as an owner) and a countdown starts.
5. Before it ends, click **Veto** as any owner. It can now never execute at this nonce; reject it in the
   Safe app (a new tx with the same nonce) to move on.
6. Propose a normal ETH transfer: LOW, executes instantly.

## Removing the guard

Removing the guard is itself high-risk: propose `setGuard(0x0000000000000000000000000000000000000000)`
on the Safe (the Safe app's transaction builder works), schedule it from the dashboard, wait out the
delay, then execute. Any owner can veto it, which is the point.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Dashboard: "SAFE_ADDRESS is missing" | `web/.env.local` not filled in, or the dev server was started before it was |
| Queue shows only on-chain schedules | no `SAFE_API_KEY` in `web/.env.local` |
| Watcher: `HTTP 401/403` from the Safe service | wrong or missing `SAFE_API_KEY` |
| Telegram: `chat not found` | wrong chat id, or you never sent the bot a message first |
| Log query errors on the dashboard | set `SCHEDULE_FROM_BLOCK` to the guard's deploy block |
| Batch from the Safe app is HIGH although harmless | `TRUSTED_DELEGATES` doesn't include the MultiSend the app used |
