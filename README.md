# SignerShield

A safety layer for [Safe](https://safe.global) multisig wallets. Normal transactions pass instantly;
high-risk ones (the kind behind the Bybit, WazirX and Drift losses) must be **scheduled**, wait out a
**delay**, and can be **vetoed by any single owner**.

> Test networks only. A buggy guard can lock a Safe — never attach this to a Safe holding real funds.

## Setup (Windows, PowerShell)

Needs Node 20+, Git (with Git Bash) and [Foundry](https://getfoundry.sh).

```powershell
git clone --recurse-submodules <this repo>; cd signershield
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
and exits non-zero if anything differs. (The same scenario also runs as a Foundry test:
`forge test --match-contract BybitReplay -vv` in `contracts/`.)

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
backend/    decoder, risk engine, Telegram alerts (coming)
web/        Next.js dashboard (coming)
demo/       live attack replay on Anvil (TypeScript + viem)
docs/       notes
```

## Known limits

- Safe v1.4.1 **modules bypass guards**, which is why `enableModule` is high risk. Safe v1.5 module guards are future work.
- Any single owner can veto, so one malicious owner can block high-risk actions (including removing the guard) — by design, at the cost of possible griefing.
- The delay is fixed at deploy time.
