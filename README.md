# SignerShield

A safety layer for [Safe](https://safe.global) multisig wallets. Normal transactions pass instantly;
high-risk ones (the kind behind the Bybit, WazirX and Drift losses) must be **scheduled**, wait out a
**delay**, and can be **vetoed by any single owner**.

> Test networks only. A buggy guard can lock a Safe — never attach this to a Safe holding real funds.

![Routine requests go through with no added delay. High-risk ones are scheduled and wait, and one owner's veto blocks them](docs/flow.png)

**Contents:** [Setup](#setup-windows-powershell) · [Attack replay](#attack-replay) · [Protect a Safe](#protect-a-safe-deploy--attach) · [Decode a transaction](#decode-a-transaction-independently) · [Telegram alerts](#telegram-alerts) · [Dashboard](#dashboard) · [High-risk rules](#what-counts-as-high-risk-v1) · [Layout](#layout) · [Known limits](#known-limits)

![The SignerShield dashboard: a protected Safe, a queue with one vetoed, one counting down and one ready transaction, and which contracts the Safe can pause](docs/dashboard.png)

*The dashboard running this repo's local demo. Every address and balance in the pictures is test data.*

**Tested:** 26 Foundry tests against a real Safe v1.4.1, including fuzz tests, and 67 backend tests.

## Setup (Windows, PowerShell)

Needs Node 20+, Git (with Git Bash) and [Foundry](https://getfoundry.sh).

```powershell
git clone --recurse-submodules https://github.com/ya5ir-dev/signershield.git; cd signershield
npm run setup     # npm install + forge install + forge build
npm test          # backend tests + guard tests
```

If `forge` is not found in PowerShell, add `%USERPROFILE%\.foundry\bin` to your PATH.

## Attack replay

```powershell
npm run replay -w demo        # live on a local Anvil chain, waits the real 2-minute delay
npm run replay:fast -w demo   # same, but fast-forwards chain time
```

Starts Anvil, deploys a real Safe v1.4.1 twice, and runs the Bybit pattern: a "token transfer" that is
really a `delegatecall` overwriting the Safe's code. Without SignerShield the Safe is drained; with it
the tx is blocked, scheduled, vetoed and still blocked after the delay. The script checks every outcome
and exits non-zero if anything differs. A real run of the fast version, shortened:

```text
=== A: Safe WITHOUT SignerShield ===
Safe holds 10 ETH
2 of 3 owners sign what their screen shows as transfer(...) — really a DELEGATECALL
Attacker calls sweepETH -> Safe now holds 0 ETH  ❌ DRAINED

=== B: Safe WITH SignerShield ===
Safe holds 10 ETH, delay 120s
1. Signed and submitted right away -> BLOCKED (NotScheduled)
2. A tricked owner schedules it -> 120s delay starts
3. Submitted during the delay -> BLOCKED (StillDelayed)
4. One honest owner vetoes it
5. Submitted after the delay -> BLOCKED (TxVetoed)
Safe still holds 10 ETH  ✅ SAFE
```

(The same scenario also runs as a Foundry test:
`forge test --match-contract BybitReplay -vv` in `contracts/`.)

## Protect a Safe (deploy + attach)

Fill in `contracts/.env` (see `.env.example`), then from `contracts/`:

```powershell
forge script script/DeployGuard.s.sol --rpc-url $env:SEPOLIA_RPC_URL --broadcast
```

- Deploys a guard bound to `SAFE_ADDRESS` with a fixed `GUARD_DELAY` (default 24h).
- Allowlists `TRUSTED_DELEGATES` (e.g. Safe's MultiSendCallOnly for that network) **before** attaching,
  because afterwards every guard change is high risk and has to wait out the delay.
- With `OWNER_PKS` (enough owner test keys to meet the threshold) it signs and attaches immediately.
  Without them it only deploys and prints the Safe transactions for the owners to submit, in order.
- Refuses before spending gas if the Safe doesn't exist, already has a guard, the delay is outside
  1s–30 days, or a key isn't an owner.

## Decode a transaction independently

```powershell
npm run analyze -w backend -- examples/bybit.json            # local ABIs only
npm run analyze -w backend -- examples/bybit.json --online   # + public signature DBs for unknown selectors
```

Outputs JSON: the decoded function and arguments (from our own ABI registry, never from a wallet UI),
every call inside a MultiSend batch, the risk level with plain-English reasons, and the **safeTxHash**
computed locally with EIP-712 — compare it with the hash your hardware wallet shows before signing.

The TypeScript rules (`backend/src/risk.ts`) mirror the guard. `backend/src/parity.test.ts` starts Anvil
and checks that the real compiled guard gives the same HIGH/LOW verdict for every test case and every
pair of cases inside a batch, and that our hash equals Safe's own `getTransactionHash`.

## Telegram alerts

Fill in the watcher part of `.env` (repo root), then:

```powershell
npm run watch -w backend
```

Every ~15s it asks the Safe Transaction Service for the Safe's pending transactions (from the current
nonce) and sends one Telegram message per new transaction:

- what it really does (decoded locally, including every call in a batch) and HIGH/LOW risk with reasons;
- what the on-chain guard will do: delay it, already scheduled (minutes left), vetoed, or no guard attached;
- a **hash check**: the safeTxHash computed independently, which the signer's hardware wallet must show.
  If the service's own hash disagrees, the alert says HASH MISMATCH, do not sign.

Service responses are treated as untrusted input and validated. A failed Telegram send is retried on the
next poll. Already-alerted transactions are remembered in memory only, so a restart re-sends alerts for
transactions that are still pending.

## Dashboard

Try it locally first, with a seeded scenario (a protected Safe, three scheduled high-risk txs, three
watched protocol contracts):

```powershell
npm run seed -w demo      # starts Anvil, deploys everything, writes web/.env.local; leave it running
npm run dev -w web        # in a second terminal: http://localhost:3000
```

Click **Use Anvil test owners** to act as the Safe's owners (local chain only), then veto or schedule.

- **Safe**: owners, threshold, balance, nonce, and whether SignerShield is attached (with its delay).
- **Queue**: pending txs from the Safe Transaction Service (with `SAFE_API_KEY`) merged with txs scheduled
  on the guard, each with its risk, a live countdown or veto status, and Schedule / Veto buttons.
- **Transaction page**: the independent decode, every batch item, reasons, and the safeTxHash to compare.
- **Pause readiness**: for each contract in `WATCHED_CONTRACTS`, whether this Safe can actually pause it
  (has `paused()`, owner not renounced, Safe is owner or holds `PAUSER_ROLE`).

The transaction page shows what a request really does, and the hash your hardware wallet must show before you sign:

![A transaction page: a DELEGATECALL marked high risk, with a countdown, the decoded function and arguments, and the hash to compare with a hardware wallet](docs/transaction.png)

For Sepolia, follow [demo/RUNBOOK.md](demo/RUNBOOK.md).

## What counts as high risk (v1)

| Rule | Why |
|---|---|
| `DELEGATECALL` to a non-allowlisted contract | Bybit: runs foreign code inside the Safe |
| Any call from the Safe to itself (owners, threshold, modules, guard, fallback handler) | changes who controls the wallet; removing the guard must be delayed too |
| Any call to the guard (allowlist changes) | otherwise an attacker allowlists first |
| `upgradeTo`, `upgradeToAndCall`, `transferOwnership`, `grantRole`, `setImplementation`, `changeAdmin` on any contract | admin/code changes on protocols the Safe controls |
| `approve(spender, max)` to a non-allowlisted spender | unlimited token drain |
| Every call inside a MultiSend batch is checked by the same rules | a batch could hide any of the above |
| Gas refunds (`gasPrice > 0`) are rejected outright | refunds can quietly pay out funds |

Everything else is low risk and passes instantly.

## Layout

```
contracts/  Foundry: SignerShieldGuard.sol + tests (real Safe v1.4.1)
backend/    decoder, risk engine, watcher + Telegram alerts
web/        Next.js dashboard
demo/       attack replay, dashboard seed, Sepolia runbook
docs/       notes
```

## Known limits

- Safe v1.4.1 **modules bypass guards**, which is why `enableModule` is high risk. Safe v1.5 module guards are future work.
- Any single owner can veto, so one malicious owner can block high-risk actions (including removing the guard) — by design, at the cost of possible griefing.
- The delay is fixed at deploy time.
