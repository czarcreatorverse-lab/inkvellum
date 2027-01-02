/** The hero picture: a payment's route through the Ink node, in flat black, violet and white. Decorative. */
export function HeroArt() {
  return (
    <svg viewBox="0 0 600 640" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full" aria-hidden="true">
      <rect width="600" height="640" fill="#0a090f" />
      <circle cx="455" cy="120" r="215" fill="#14121c" />
      <circle cx="455" cy="120" r="214" fill="none" stroke="#a78bfa" strokeOpacity="0.35" />
      <circle cx="455" cy="120" r="160" fill="none" stroke="#a78bfa" strokeOpacity="0.25" />
      <circle cx="290" cy="315" r="205" fill="#7132f5" />
      <g fill="none" stroke="#f3eeff">
        <ellipse cx="290" cy="315" rx="272" ry="104" transform="rotate(-24 290 315)" strokeOpacity="0.9" strokeWidth="1.5" />
        <ellipse cx="290" cy="315" rx="272" ry="104" transform="rotate(38 290 315)" strokeOpacity="0.45" strokeWidth="1.5" />
        <circle cx="290" cy="315" r="142" strokeOpacity="0.4" strokeWidth="1.5" strokeDasharray="3 9" />
      </g>
      <path d="M52 92c68-28 124 6 122 70-2 62-58 104-104 96C24 250 24 150 52 92Z" fill="#a78bfa" />
      <g transform="rotate(17 392 262)"><rect x="336" y="206" width="112" height="112" rx="28" fill="#fff" /><circle cx="392" cy="262" r="17" fill="#0a090f" /></g>
      <circle cx="172" cy="432" r="70" fill="#14121c" />
      <path d="M112 470c70-70 150 24 236 4 60-14 92-46 128-74" fill="none" stroke="#fff" strokeWidth="9" strokeLinecap="round" />
      <circle cx="476" cy="400" r="19" fill="#a78bfa" className="origin-center motion-safe:animate-pulse-node [transform-box:fill-box]" />
      <circle cx="476" cy="400" r="19" fill="#fff" />
      <circle cx="541" cy="203" r="9" fill="#fff" /><circle cx="42" cy="427" r="6" fill="#a78bfa" />
    </svg>
  );
}

const MOTIFS = {
  // A loan going out and coming back round.
  credit: <><circle cx="150" cy="110" r="88" fill="#7132f5" /><path d="M150 22a88 88 0 0 1 0 176" fill="#a78bfa" /><circle cx="150" cy="110" r="40" fill="#0a090f" /><circle cx="238" cy="110" r="15" fill="#fff" /><path d="M20 172c60-46 90 30 150 4" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" /></>,
  // Principal stays put while the interest rises off it.
  yield: <><rect x="34" y="122" width="232" height="130" rx="30" fill="#7132f5" /><circle cx="92" cy="98" r="24" fill="#a78bfa" /><circle cx="156" cy="66" r="17" fill="#fff" /><circle cx="210" cy="36" r="10" fill="#a78bfa" /><path d="M34 160h232" stroke="#0a090f" strokeOpacity="0.35" strokeWidth="6" /></>,
  // A seal: rings closing on one signed point.
  verify: <><circle cx="150" cy="110" r="88" fill="#7132f5" /><path d="M150 22a88 88 0 0 1 88 88h-32a56 56 0 0 0-56-56Z" fill="#a78bfa" /><g stroke="#fff" strokeOpacity="0.7" strokeWidth="2">{Array.from({ length: 24 }, (_, i) => <path key={i} d="M150 32v9" transform={`rotate(${i * 15} 150 110)`} />)}</g><circle cx="150" cy="110" r="56" fill="#0a090f" /><circle cx="150" cy="110" r="38" fill="none" stroke="#a78bfa" strokeWidth="2" strokeDasharray="3 7" /><circle cx="150" cy="110" r="20" fill="#fff" /><circle cx="150" cy="110" r="7" fill="#0a090f" /><ellipse cx="150" cy="110" rx="138" ry="44" transform="rotate(-24 150 110)" fill="none" stroke="#f3eeff" strokeOpacity="0.85" strokeWidth="1.5" /><circle cx="276" cy="54" r="9" fill="#fff" /><circle cx="24" cy="166" r="6" fill="#a78bfa" /></>,
  // A stack of pages, the top one marked up.
  docs: <><rect x="112" y="26" width="118" height="150" rx="20" transform="rotate(14 171 101)" fill="#a78bfa" /><rect x="84" y="34" width="122" height="156" rx="20" fill="#7132f5" /><g fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round"><path d="M108 78h52" /><path d="M108 104h74" strokeOpacity="0.55" /><path d="M108 130h74" strokeOpacity="0.55" /></g><circle cx="182" cy="164" r="15" fill="#fff" /><circle cx="182" cy="164" r="5" fill="#0a090f" /></>,
  // Agents around one shared hub.
  ecosystem: <><circle cx="150" cy="110" r="88" fill="none" stroke="#a78bfa" strokeOpacity="0.5" strokeWidth="1.5" strokeDasharray="3 9" /><g stroke="#a78bfa" strokeWidth="5" strokeLinecap="round"><path d="M150 110 74 66" /><path d="M150 110 232 78" /><path d="M150 110 190 188" /><path d="M150 110 88 172" /></g><circle cx="150" cy="110" r="46" fill="#7132f5" /><circle cx="150" cy="110" r="15" fill="#fff" /><circle cx="74" cy="66" r="25" fill="#a78bfa" /><circle cx="232" cy="78" r="19" fill="#fff" /><circle cx="190" cy="188" r="22" fill="#7132f5" /><circle cx="88" cy="172" r="14" fill="#fff" /></>,
  // Three places, with the first one lit.
  rewards: <><rect x="108" y="74" width="84" height="190" rx="22" fill="#7132f5" /><rect x="14" y="122" width="84" height="142" rx="22" fill="#a78bfa" /><rect x="202" y="150" width="84" height="114" rx="22" fill="#fff" /><circle cx="150" cy="36" r="22" fill="#fff" /><circle cx="150" cy="36" r="7" fill="#0a090f" /><circle cx="56" cy="94" r="11" fill="#7132f5" /><circle cx="244" cy="124" r="9" fill="#a78bfa" /></>,
  // Two halves of a request plugging together.
  integrate: <><path d="M-80 60h200a50 50 0 0 1 0 100H-80Z" fill="#7132f5" /><path d="M400 60H200a50 50 0 0 0 0 100h200Z" fill="#a78bfa" /><circle cx="160" cy="110" r="21" fill="#fff" /><circle cx="160" cy="110" r="7" fill="#0a090f" /></>,
};

/** Title sheet for the inner pages, split like the hero. */
export function PageHead({ title, motif, children }: { title: string; motif: keyof typeof MOTIFS; children: React.ReactNode }) {
  return (
    <div className="frame grid overflow-hidden md:grid-cols-[1fr_minmax(15rem,30%)]">
      <div className="pad md:py-14">
        <h1>{title}</h1>
        <div className="mt-5 max-w-[56ch] text-lg text-muted">{children}</div>
      </div>
      <div className="relative min-h-52 bg-ink"><svg viewBox="0 0 300 220" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full" aria-hidden="true">{MOTIFS[motif]}</svg></div>
    </div>
  );
}
