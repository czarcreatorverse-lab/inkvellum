import { INK_EXPLORER_URL } from "@vellum-ink/config";
import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Plus_Jakarta_Sans } from "next/font/google";
import type { ReactNode } from "react";
import { Nav } from "@/components/nav";
import { VellumMark } from "@/components/VellumMark";
import { GATEWAY_URL, HAS_GATEWAY, NPM_URL, REPO_URL, SITE_URL } from "@/lib/site";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono" });

const description = "Frontier AI inference on Ink, paid per call in USDC or USD₮0. No signup, no deposit, and a signed receipt for every call.";
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "Vellum Ink — Agentic AI Inference on Ink", template: "%s · Vellum Ink" },
  description,
  // Without a title here, each page's preview uses its own title and description.
  openGraph: { siteName: "Vellum Ink", type: "website" },
  twitter: { card: "summary_large_image" },
};
export const viewport: Viewport = { themeColor: "#f7f6fa" };

const LINKS = [
  ["GitHub", REPO_URL], ["npm (@vellum-ink/mcp)", NPM_URL], ["Ink Explorer", INK_EXPLORER_URL],
  ...(HAS_GATEWAY ? [["x402.json", `${GATEWAY_URL}/.well-known/x402.json`]] : []),
] as [string, string][];

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${jakarta.variable} ${mono.variable}`}>
      <body className="flex min-h-dvh flex-col font-sans leading-relaxed antialiased">
        <Nav />
        <main className="flex-1 pt-3">{children}</main>
        <footer className="wrap mt-16 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-2 rounded-[28px] bg-ink px-6 py-6 text-sm text-white">
            <p className="flex items-center gap-2.5 text-base font-semibold tracking-tight [word-spacing:0.12em]"><VellumMark size={24} variant="dark-bg" />vellum ink</p>
            <ul className="flex flex-wrap gap-x-6">{LINKS.map(([label, href]) => <li key={label}><a className="inline-flex min-h-11 items-center text-white underline decoration-white/50 underline-offset-4 hover:text-violet-soft hover:decoration-violet-soft" href={href}>{label}</a></li>)}</ul>
          </div>
        </footer>
      </body>
    </html>
  );
}
