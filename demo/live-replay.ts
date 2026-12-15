// Live Bybit-style attack replay on a real local chain (Anvil).
//   A) a Safe WITHOUT SignerShield signs a fake "transfer" -> its code is replaced -> drained.
//   B) a Safe WITH SignerShield signs the same thing -> blocked, scheduled, vetoed, still blocked.
// Usage: npm run replay        (waits the real 2-minute delay)
//        npm run replay:fast   (fast-forwards chain time instead)
import { encodeFunctionData, formatEther, parseEther, type Address } from "viem";
import { foundry } from "viem/chains";
import { artifact, attacker, buildContracts, localChain, owner0, owner2 } from "./lib";

const FAST = process.argv.includes("--fast");
const DELAY = 120n; // seconds; production would use 24h
const { pub, test, Safe, Guard, startAnvil, deploy, write, safeFactory, execSafeTx } = localChain(8545);
const FakeToken = artifact("BybitAttack.sol", "FakeToken");
const Backdoor = artifact("BybitAttack.sol", "Backdoor");

const log = (s = "") => console.log(s);
const eth = async (a: Address) => `${formatEther(await pub.getBalance({ address: a }))} ETH`;
const masterCopy = async (safe: Address) =>
  `0x${(await pub.getStorageAt({ address: safe, slot: "0x0" }))!.slice(26)}` as Address;

async function waitOut(seconds: bigint) {
  if (FAST) {
    await test.increaseTime({ seconds: Number(seconds) });
    await test.mine({ blocks: 1 });
    log(`   ...fast-forwarded ${seconds}s of chain time`);
    return;
  }
  for (let left = Number(seconds); left > 0; left -= 15) {
    log(`   ...${left}s left in the delay`);
    await new Promise((r) => setTimeout(r, Math.min(15, left) * 1000));
  }
  await test.mine({ blocks: 1 }); // new block so block.timestamp catches up with real time
}

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(`REPLAY CHECK FAILED: ${what}`);
}

async function main() {
  log("Building contracts...");
  buildContracts();
  const anvil = await startAnvil();
  try {
    log(`Anvil running on http://127.0.0.1:8545 (chain ${foundry.id})${FAST ? "  [fast mode]" : ""}\n`);
    const { singleton, newSafe } = await safeFactory();
    const fakeToken = await deploy(FakeToken);
    const backdoor = await deploy(Backdoor);
    const looksLikeTransfer = encodeFunctionData({
      abi: FakeToken.abi, functionName: "transfer", args: [backdoor, 0n],
    });

    // ---------------- A: no protection
    const safeA = await newSafe(1n);
    log("=== A: Safe WITHOUT SignerShield ===");
    log(`Safe ${safeA} holds ${await eth(safeA)}`);
    log(`2 of 3 owners sign what their screen shows as transfer(...) — really a DELEGATECALL`);
    check((await execSafeTx(safeA, fakeToken, looksLikeTransfer, 1)) === null, "A: attack tx should execute");
    log(`Safe code (masterCopy) is now the attacker's backdoor: ${(await masterCopy(safeA)) === backdoor.toLowerCase()}`);
    await write(safeA, Backdoor.abi, "sweepETH", [attacker.address], attacker);
    log(`Attacker calls sweepETH -> Safe now holds ${await eth(safeA)}  ❌ DRAINED\n`);
    check((await pub.getBalance({ address: safeA })) === 0n, "A: Safe should be drained");

    // ---------------- B: with SignerShield
    const safeB = await newSafe(2n);
    const guard = await deploy(Guard, [safeB, DELAY]);
    check((await execSafeTx(safeB, safeB, encodeFunctionData({ abi: Safe.abi, functionName: "setGuard", args: [guard] }), 0)) === null, "B: setGuard");
    log("=== B: Safe WITH SignerShield ===");
    log(`Safe ${safeB} holds ${await eth(safeB)}, guard ${guard}, delay ${DELAY}s`);
    const high = await pub.readContract({ address: guard, abi: Guard.abi, functionName: "isHighRisk", args: [fakeToken, 0n, looksLikeTransfer, 1] });
    log(`⚠️  HIGH RISK: ${high} — this transaction DELEGATECALLs an unknown contract and can replace your wallet's code`);

    let blocked = await execSafeTx(safeB, fakeToken, looksLikeTransfer, 1);
    log(`1. Signed and submitted right away -> BLOCKED (${blocked})`);
    check(blocked === "NotScheduled", "B1");

    const nonce = await pub.readContract({ address: safeB, abi: Safe.abi, functionName: "nonce" });
    await write(guard, Guard.abi, "schedule", [fakeToken, 0n, looksLikeTransfer, 1, nonce], owner0);
    log(`2. A tricked owner schedules it -> ${DELAY}s delay starts`);
    blocked = await execSafeTx(safeB, fakeToken, looksLikeTransfer, 1);
    log(`3. Submitted during the delay -> BLOCKED (${blocked})`);
    check(blocked === "StillDelayed", "B3");

    const key = await pub.readContract({ address: guard, abi: Guard.abi, functionName: "txKey", args: [fakeToken, 0n, looksLikeTransfer, 1, nonce] });
    await write(guard, Guard.abi, "veto", [key], owner2);
    log(`4. One honest owner (${owner2.address.slice(0, 10)}…) vetoes it`);
    await waitOut(DELAY);
    blocked = await execSafeTx(safeB, fakeToken, looksLikeTransfer, 1);
    log(`5. Submitted after the delay -> BLOCKED (${blocked})`);
    check(blocked === "TxVetoed", "B5");

    log(`Safe code unchanged: ${(await masterCopy(safeB)) === singleton.toLowerCase()}`);
    log(`Safe still holds ${await eth(safeB)}  ✅ SAFE`);
    check((await pub.getBalance({ address: safeB })) === parseEther("10"), "B: funds intact");
  } finally {
    anvil.kill();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
