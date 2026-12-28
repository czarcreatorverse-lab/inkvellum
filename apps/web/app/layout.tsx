import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Plus_Jakarta_Sans } from "next/font/google";
import type { ReactNode } from "react";
import { Nav } from "@/components/nav";
import { SITE_URL } from "@/lib/site";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono" });

const description = "Frontier AI inference on Ink, paid per call in USDC or USD₮0. No signup, no deposit, and a signed receipt for every call.";
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "Vellum Ink: pay-per-call AI on Ink", template: "%s · Vellum Ink" },
  description,
  openGraph: { title: "Vellum Ink", description, siteName: "Vellum Ink", type: "website" },
};
export const viewport: Viewport = { themeColor: "#f7f6fa" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${jakarta.variable} ${mono.variable}`}>
      <body className="flex min-h-dvh flex-col font-sans leading-relaxed antialiased">
        <Nav />
        <main className="flex-1 pt-3">{children}</main>
        <footer className="wrap mt-16 pb-4">
          <div className="flex flex-wrap justify-between gap-x-8 gap-y-2 rounded-[28px] bg-ink px-6 py-6 text-sm text-white">
            <p>Vellum Ink ($VLM) on Ink, chain 57073</p>
            <a className="link hover:text-violet-soft" href="https://github.com/czarcreatorverse-lab/vellum-ink">Source</a>
          </div>
        </footer>
      </body>
    </html>
  );
}
