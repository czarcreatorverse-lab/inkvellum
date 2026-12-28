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
      <body className="flex min-h-dvh flex-col font-sans antialiased">
        <Nav />
        <main className="flex-1 pt-6 md:pt-8">{children}</main>
        <footer className="section on-dark bg-ink text-white">
          <div className="wrap flex min-h-22 flex-wrap items-center justify-between gap-x-8 gap-y-2 py-5">
            <p className="flex items-center gap-2.5 text-base font-semibold tracking-tight [word-spacing:0.12em]"><VellumMark size={24} variant="dark-bg" />vellum ink</p>
            <ul className="flex flex-wrap gap-x-7">{LINKS.map(([label, href]) => <li key={label}><a className="inline-flex min-h-11 items-center text-[0.90625rem] text-white/72 underline-offset-4 hover:text-white hover:underline" href={href}>{label}</a></li>)}</ul>
          </div>
        </footer>
      </body>
    </html>
  );
}
