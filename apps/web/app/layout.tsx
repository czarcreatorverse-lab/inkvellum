import { INK_EXPLORER_URL } from "@inkvellum/config";
import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Plus_Jakarta_Sans } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";
import { Nav } from "@/components/nav";
import { InkVellumMark } from "@/components/InkVellumMark";
import { GATEWAY_URL, HAS_GATEWAY, NPM_URL, PRODUCT_LINKS, REPO_URL, SITE_LINKS, SITE_URL } from "@/lib/site";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono" });

const description = "Frontier AI inference on Ink, paid per call in USDC or USD₮0. No signup, no deposit, and a signed receipt for every call.";
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "inkVellum — Agentic AI Inference on Ink", template: "%s · inkVellum" },
  description,
  // Without a title here, each page's preview uses its own title and description.
  openGraph: { siteName: "inkVellum", type: "website" },
  twitter: { card: "summary_large_image" },
};
export const viewport: Viewport = { themeColor: "#f7f6fa" };

const LINKS = [
  ["GitHub", REPO_URL], ["npm (@vellum-ink/mcp)", NPM_URL], ["Ink Explorer", INK_EXPLORER_URL],
  ...(HAS_GATEWAY ? [["x402.json", `${GATEWAY_URL}/.well-known/x402.json`]] : []),
] as [string, string][];

const FOOT_LINK = "inline-flex min-h-11 items-center text-white underline decoration-white/50 underline-offset-4 hover:text-violet-soft hover:decoration-violet-soft";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${jakarta.variable} ${mono.variable}`}>
      <body className="flex min-h-dvh flex-col font-sans leading-relaxed antialiased">
        <Nav />
        <main className="flex-1 pt-3">{children}</main>
        <footer className="wrap mt-16 pb-4">
          <div className="grid gap-x-8 gap-y-4 rounded-[28px] bg-ink px-6 py-6 text-sm text-white lg:grid-cols-[auto_1fr]">
            <p className="flex items-center gap-2.5 self-start text-base font-semibold tracking-tight lg:min-h-11"><InkVellumMark size={24} variant="dark-bg" />inkVellum</p>
            <div className="grid gap-y-1 lg:justify-items-end">
              <nav aria-label="Footer"><ul className="flex flex-wrap gap-x-6">{[...PRODUCT_LINKS, ...SITE_LINKS].map(([href, label]) => <li key={href}><Link className={FOOT_LINK} href={href}>{label}</Link></li>)}</ul></nav>
              <ul className="flex flex-wrap gap-x-6">{LINKS.map(([label, href]) => <li key={label}><a className={FOOT_LINK} href={href}>{label}</a></li>)}</ul>
            </div>
          </div>
        </footer>
      </body>
    </html>
  );
}
