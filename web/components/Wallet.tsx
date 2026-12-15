"use client";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { useConnect, useConnection, useConnectors, useDisconnect } from "wagmi";
import { short } from "@/lib/chain";

// Which of the connected addresses acts (the local test connector exposes all three Safe owners).
const ActingAccount = createContext<[Address | undefined, (a: Address) => void]>([undefined, () => {}]);
export const useActingAccount = () => useContext(ActingAccount)[0];

export function ActingAccountProvider({ children }: { children: ReactNode }) {
  const { addresses } = useConnection();
  const [picked, setActing] = useState<Address>();
  // The picked address if it's still connected, else the first connected one.
  const acting = picked && addresses?.includes(picked) ? picked : addresses?.[0];
  return <ActingAccount.Provider value={[acting, setActing]}>{children}</ActingAccount.Provider>;
}

export function Wallet() {
  const { isConnected, addresses } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const [acting, setActing] = useContext(ActingAccount);

  if (!isConnected) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {connectors.map((c) => (
          <button
            key={c.uid}
            onClick={() => connect.mutate({ connector: c })}
            className="rounded-md border border-cyan-500/60 px-3 py-1.5 text-sm font-medium text-cyan-300 hover:bg-cyan-500/10"
          >
            {c.type === "mock" ? "Use Anvil test owners" : `Connect ${c.name}`}
          </button>
        ))}
        {connect.error && <span className="text-sm text-red-400">{connect.error.message.split("\n")[0]}</span>}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 text-sm">
      {addresses && addresses.length > 1 ? (
        <label className="flex items-center gap-2">
          <span className="text-zinc-400">Acting as</span>
          <select
            value={acting}
            onChange={(e) => setActing(e.target.value as Address)}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono"
          >
            {addresses.map((a) => <option key={a} value={a}>{short(a)}</option>)}
          </select>
        </label>
      ) : (
        <span className="font-mono text-zinc-300">{acting && short(acting)}</span>
      )}
      <button onClick={() => disconnect.mutate()} className="rounded-md px-2 py-1 text-zinc-400 hover:text-zinc-100">
        Disconnect
      </button>
    </div>
  );
}
