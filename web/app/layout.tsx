import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { Providers } from "@/components/Providers";
import { ActingAccountProvider, Wallet } from "@/components/Wallet";
import { CHAIN } from "@/lib/chain";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "SignerShield",
  description: "Independent decoding, delays and vetoes for high-risk Safe transactions",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full bg-zinc-950 text-zinc-100">
        <Providers>
          <ActingAccountProvider>
            <header className="border-b border-zinc-800 bg-zinc-950/80">
              <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-4">
                <Link href="/" className="flex items-center gap-2 text-lg font-bold tracking-tight">
                  <span aria-hidden>🛡</span> SignerShield
                  <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-400">{CHAIN.name}</span>
                </Link>
                <Wallet />
              </div>
            </header>
            <main className="mx-auto grid max-w-6xl gap-6 px-6 py-8">{children}</main>
          </ActingAccountProvider>
        </Providers>
      </body>
    </html>
  );
}
