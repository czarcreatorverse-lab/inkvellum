"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { REPO_URL } from "@/lib/site";
import { VellumMark } from "./VellumMark";

const LINKS = [["/#pricing", "Pricing"], ["/credit", "Credit"], ["/yield", "Yield"], ["/verify", "Verify"], ["/integrations", "Integrate"]] as const;

export function Nav() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  return (
    <header className="wrap pt-3 md:pt-5">
      <nav aria-label="Main" className="frame flex flex-wrap items-center gap-2 p-2 md:rounded-full">
        <Link href="/" className="flex min-h-11 items-center gap-2.5 rounded-full pr-3 pl-2.5 text-lg font-semibold tracking-tight whitespace-nowrap [word-spacing:0.12em] hover:text-violet" aria-label="vellum ink, home"><VellumMark size={26} />vellum ink</Link>
        <button type="button" className="pill ml-auto md:hidden" aria-expanded={open} aria-controls="nav-links" onClick={() => setOpen(!open)}>{open ? "Close" : "Menu"}</button>
        <ul id="nav-links" className={`${open ? "grid" : "hidden"} w-full grid-cols-2 gap-2 md:flex md:w-auto`}>
          {LINKS.map(([href, label]) => (
            <li key={href}><Link href={href} className="pill w-full md:max-lg:px-2.5!" aria-current={path === href ? "page" : undefined} onClick={() => setOpen(false)}>{label}</Link></li>
          ))}
        </ul>
        <div className="ml-auto hidden items-center gap-2 md:flex">
          <p className="flex min-h-11 items-center gap-2 rounded-full bg-violet-tint px-4 font-mono text-[0.8125rem] whitespace-nowrap"><span className="size-2 rounded-full bg-violet" aria-hidden="true" />Ink · 57073</p>
          <a href={REPO_URL} className="pill hidden! lg:inline-flex!">GitHub</a>
        </div>
      </nav>
    </header>
  );
}
