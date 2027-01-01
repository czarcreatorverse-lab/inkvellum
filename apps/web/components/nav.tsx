"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { REPO_URL } from "@/lib/site";
import { InkVellumMark } from "./InkVellumMark";

const LINKS = [["/#pricing", "Pricing"], ["/credit", "Credit"], ["/yield", "Yield"], ["/verify", "Verify"], ["/integrations", "Integrate"], ["/docs", "Docs"], ["/ecosystem", "Ecosystem"]] as const;

export function Nav() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  return (
    <header className="wrap pt-3 md:pt-5">
      <nav aria-label="Main" className="frame flex flex-wrap items-center gap-2 p-2 lg:rounded-full">
        <Link href="/" className="flex min-h-11 items-center gap-2.5 rounded-full pr-3 pl-2.5 text-lg font-semibold tracking-tight whitespace-nowrap hover:text-violet" aria-label="inkVellum, home"><InkVellumMark size={26} />inkVellum</Link>
        <button type="button" className="pill ml-auto lg:hidden" aria-expanded={open} aria-controls="nav-links" onClick={() => setOpen(!open)}>{open ? "Close" : "Menu"}</button>
        <ul id="nav-links" className={`${open ? "grid" : "hidden"} w-full grid-cols-2 gap-2 sm:grid-cols-4 lg:flex lg:w-auto`}>
          {LINKS.map(([href, label]) => (
            <li key={href}><Link href={href} className="pill w-full lg:max-xl:px-3!" aria-current={path === href ? "page" : undefined} onClick={() => setOpen(false)}>{label}</Link></li>
          ))}
        </ul>
        <a href={REPO_URL} className="pill ml-auto hidden! lg:inline-flex!">GitHub</a>
      </nav>
    </header>
  );
}
