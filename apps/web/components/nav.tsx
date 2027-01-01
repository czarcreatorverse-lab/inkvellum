"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PRODUCT_LINKS, REPO_URL, SITE_LINKS } from "@/lib/site";
import { InkVellumMark } from "./InkVellumMark";

export function Nav() {
  const path = usePathname();
  const [open, setOpen] = useState(false); // the phone menu
  const [product, setProduct] = useState(false); // the Product dropdown
  const dropdown = useRef<HTMLLIElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); setProduct(false); };
  useEffect(close, [path]);

  useEffect(() => {
    if (!product) return;
    const outside = (e: PointerEvent) => { if (!dropdown.current?.contains(e.target as Node)) setProduct(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") { setProduct(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [product]);

  const current = (href: string) => (path === href ? "page" : undefined);
  const inProduct = PRODUCT_LINKS.some(([href]) => href === path);

  return (
    <header className="wrap relative z-40 pt-3 md:pt-5">
      <nav aria-label="Main" className="frame flex flex-wrap items-center gap-2 p-2 md:rounded-full">
        <Link href="/" className="flex min-h-11 items-center gap-2.5 rounded-full pr-3 pl-2.5 text-lg font-semibold tracking-tight whitespace-nowrap hover:text-violet" aria-label="inkVellum, home"><InkVellumMark size={26} />inkVellum</Link>

        <ul className="hidden gap-2 md:flex">
          {/* A blur with no new target is a click in Safari, so only leaving by keyboard closes it here. */}
          <li ref={dropdown} className="relative" onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setProduct(false); }}>
            <button ref={trigger} type="button" className="pill gap-2" aria-expanded={product} aria-controls="product-links" aria-current={inProduct ? "true" : undefined} onClick={() => setProduct(!product)}>
              Product
              <svg width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={product ? "rotate-180" : ""}><path d="m1 1 4 4 4-4" /></svg>
            </button>
            <ul id="product-links" className={`${product ? "grid" : "hidden"} absolute top-full left-0 mt-2 w-56 gap-1 rounded-[22px] border border-rule bg-surface p-2 shadow-[0_24px_48px_-16px_rgb(10_9_15/0.28)]`}>
              {PRODUCT_LINKS.map(([href, label]) => <li key={href}><Link href={href} className="flex min-h-11 items-center rounded-[14px] px-3.5 text-[0.9375rem] font-medium hover:bg-violet-tint aria-[current=page]:bg-ink aria-[current=page]:text-white" aria-current={current(href)} onClick={close}>{label}</Link></li>)}
            </ul>
          </li>
          {SITE_LINKS.map(([href, label]) => <li key={href}><Link href={href} className="pill" aria-current={current(href)}>{label}</Link></li>)}
        </ul>

        <a href={REPO_URL} className="pill ml-auto px-0!" aria-label="GitHub">
          <svg width="20" height="20" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" /></svg>
        </a>
        <button type="button" className="pill md:hidden" aria-expanded={open} aria-controls="phone-menu" onClick={() => setOpen(!open)}>{open ? "Close" : "Menu"}</button>

        <div id="phone-menu" className={`${open ? "grid" : "hidden"} w-full gap-2 md:hidden`}>
          <p id="phone-product" className="px-2.5 pt-2 text-sm font-semibold text-muted">Product</p>
          <ul aria-labelledby="phone-product" className="grid grid-cols-2 gap-2">
            {PRODUCT_LINKS.map(([href, label]) => <li key={href}><Link href={href} className="pill w-full px-2!" aria-current={current(href)} onClick={close}>{label}</Link></li>)}
          </ul>
          <ul className="grid grid-cols-2 gap-2 border-t border-rule pt-2">
            {SITE_LINKS.map(([href, label]) => <li key={href}><Link href={href} className="pill w-full" aria-current={current(href)} onClick={close}>{label}</Link></li>)}
          </ul>
        </div>
      </nav>
    </header>
  );
}
