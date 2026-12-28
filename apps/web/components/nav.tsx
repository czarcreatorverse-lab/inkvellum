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
    <header className="border-b border-rule">
      <nav aria-label="Main" className="wrap flex min-h-17 flex-wrap items-center gap-x-4 py-3 md:py-0 lg:gap-x-8">
        <Link href="/" className="flex min-h-11 items-center gap-2.5 rounded-md text-lg font-semibold tracking-tight whitespace-nowrap [word-spacing:0.12em] hover:text-violet" aria-label="vellum ink, home"><VellumMark size={26} />vellum ink</Link>
        <button type="button" className="button-ghost ml-auto rounded-md! md:hidden" aria-expanded={open} aria-controls="nav-links" onClick={() => setOpen(!open)}>{open ? "Close" : "Menu"}</button>
        <ul id="nav-links" className={`${open ? "grid" : "hidden"} -mx-3 w-[calc(100%+1.5rem)] grid-cols-2 pt-2 md:mx-0 md:flex md:w-auto md:pt-0 lg:gap-1`}>
          {LINKS.map(([href, label]) => (
            <li key={href}><Link href={href} className="nav-link md:max-lg:px-2.5" aria-current={path === href ? "page" : undefined} onClick={() => setOpen(false)}>{label}</Link></li>
          ))}
        </ul>
        <div className="ml-auto hidden items-center gap-5 md:flex">
          <p className="flex items-center gap-2 font-mono text-[0.8125rem] whitespace-nowrap text-muted"><span className="size-1.5 rounded-full bg-violet" aria-hidden="true" />Ink · 57073</p>
          <a href={REPO_URL} className="button-ghost button-small hidden! lg:inline-flex!">GitHub<span aria-hidden="true" className="ml-1.5 text-muted">↗</span></a>
        </div>
      </nav>
    </header>
  );
}
