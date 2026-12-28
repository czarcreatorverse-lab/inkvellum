"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

const LINKS = [["/#pricing", "Pricing"], ["/credit", "Credit"], ["/yield", "Yield"], ["/verify", "Verify"], ["/integrations", "Integrate"]] as const;

export function Nav() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  return (
    <header className="wrap pt-3 md:pt-5">
      <nav aria-label="Main" className="frame flex flex-wrap items-center gap-2 p-2 md:rounded-full">
        <Link href="/" className="button text-lg tracking-tight" aria-label="Vellum Ink home">Vellum.</Link>
        <button type="button" className="pill ml-auto md:hidden" aria-expanded={open} aria-controls="nav-links" onClick={() => setOpen(!open)}>{open ? "Close" : "Menu"}</button>
        <ul id="nav-links" className={`${open ? "grid" : "hidden"} w-full grid-cols-2 gap-2 md:flex md:w-auto`}>
          {LINKS.map(([href, label]) => (
            <li key={href}><Link href={href} className="pill w-full" aria-current={path === href ? "page" : undefined} onClick={() => setOpen(false)}>{label}</Link></li>
          ))}
        </ul>
        <p className="ml-auto hidden items-center gap-2 pr-4 font-mono text-sm text-muted lg:flex"><span className="size-2 rounded-full bg-violet" aria-hidden="true" />Ink · 57073</p>
      </nav>
    </header>
  );
}
