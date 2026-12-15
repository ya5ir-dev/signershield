"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { createConfig, http, WagmiProvider, type Transport } from "wagmi";
import { injected, mock } from "wagmi/connectors";
import { CHAIN, IS_LOCAL, RPC_URL } from "@/lib/chain";

// Anvil's public default accounts 0-2 (the seeded Safe's owners). Local chain only: Anvil signs for them.
const ANVIL_OWNERS = [
  "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
] as const;

const config = createConfig({
  chains: [CHAIN],
  connectors: IS_LOCAL ? [injected(), mock({ accounts: ANVIL_OWNERS })] : [injected()],
  transports: { [CHAIN.id]: http(RPC_URL) } as Record<(typeof CHAIN)["id"], Transport>,
  ssr: true,
});

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
