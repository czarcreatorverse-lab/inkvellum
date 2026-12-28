import type { Metadata, Viewport } from "next";
import { EB_Garamond, IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";
import { SITE_URL } from "@/lib/site";
import "./globals.css";

const garamond = EB_Garamond({ subsets: ["latin"], variable: "--font-garamond" });
const plex = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-plex" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono" });

const description = "Frontier AI inference on Ink, paid per call in USDC or USD₮0. No signup, no deposit, and a signed receipt for every call.";
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "Vellum Ink: pay-per-call AI on Ink", template: "%s · Vellum Ink" },
  description,
  openGraph: { title: "Vellum Ink", description, siteName: "Vellum Ink", type: "website" },
};
export const viewport: Viewport = { themeColor: "#f2f1ea" };

const NAV = [["/credit", "Credit"], ["/yield", "Yield"], ["/verify", "Verify"], ["/integrations", "Integrate"]] as const;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${garamond.variable} ${plex.variable} ${mono.variable}`}>
      <body className="flex min-h-dvh flex-col font-sans leading-relaxed antialiased">
        <header className="border-b border-rule">
          <nav aria-label="Main" className="wrap flex min-h-16 items-center justify-between gap-4">
            <Link href="/" className="font-display text-xl font-medium whitespace-nowrap">Vellum Ink</Link>
            <ul className="flex gap-3 text-sm sm:gap-7 sm:text-base">
              {NAV.map(([href, label]) => <li key={href}><Link href={href} className="inline-block py-3 underline-offset-4 hover:underline">{label}</Link></li>)}
            </ul>
          </nav>
        </header>
        <main className="flex-1">{children}</main>
        <footer className="mt-24 border-t border-rule">
          <div className="wrap flex flex-wrap justify-between gap-x-8 gap-y-2 py-8 text-sm text-wash">
            <p>Vellum Ink ($VLM) on Ink, chain 57073</p>
            <a className="link" href="https://github.com/czarcreatorverse-lab/vellum-ink">Source</a>
          </div>
        </footer>
      </body>
    </html>
  );
}
