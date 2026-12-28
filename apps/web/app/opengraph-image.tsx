import { ImageResponse } from "next/og";
import { VellumMark } from "@/components/VellumMark";

export const alt = "Vellum Ink. Frontier AI inference on Ink.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const HEADLINE = "Frontier AI inference on Ink.";
const SUBTITLE = "Pay per call with x402 USDC · Agent credit through Tydro’s audited Aave v3";
const PILLS = ["Inkchain 57073", "x402 v2", "@vellum-ink/mcp", "Tydro Credit"];

/** The site's typeface. If Google Fonts cannot be reached while building, the card uses the built-in one instead. */
async function jakarta(weight: 500 | 700) {
  try {
    const css = await (await fetch(`https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@${weight}`)).text();
    const url = css.match(/src: url\((\S+)\) format\('truetype'\)/)?.[1];
    const res = url && (await fetch(url));
    return res && res.ok ? [{ name: "Jakarta", weight, data: await res.arrayBuffer() }] : [];
  } catch { return []; }
}

export default async function OpenGraphImage() {
  const fonts = (await Promise.all([jakarta(500), jakarta(700)])).flat();
  return new ImageResponse(
    (
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: "100%", height: "100%", padding: 72, color: "#FFFFFF", fontFamily: "Jakarta", fontWeight: 500, backgroundColor: "#0A090F" }}>
        {/* A box centred on the corner, because this renderer misplaces "circle at 100% 0%". */}
        <div style={{ position: "absolute", top: -650, right: -650, width: 1300, height: 1300, backgroundImage: "radial-gradient(circle at center, rgba(113, 50, 245, 0.6), rgba(113, 50, 245, 0) 70%)" }} />
        <div style={{ display: "flex", alignItems: "center", gap: 24, fontSize: 46, fontWeight: 700, letterSpacing: -1.4 }}><VellumMark size={88} variant="dark-bg" /><div style={{ display: "flex", gap: 13 }}><span>vellum</span><span>ink</span></div></div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 74, fontWeight: 700, letterSpacing: -3, lineHeight: 1.05 }}>{HEADLINE}</div>
          <div style={{ marginTop: 26, fontSize: 28, color: "#B9B4C7" }}>{SUBTITLE}</div>
        </div>
        <div style={{ display: "flex", gap: 14 }}>
          {PILLS.map((label, i) => {
            const last = i === PILLS.length - 1;
            return <div key={label} style={{ display: "flex", padding: "13px 26px", borderRadius: 999, fontSize: 25, border: `2px solid ${last ? "#7132F5" : "rgba(255, 255, 255, 0.3)"}`, backgroundColor: last ? "#7132F5" : "transparent" }}>{label}</div>;
          })}
        </div>
      </div>
    ),
    { ...size, ...(fonts.length > 0 && { fonts }) },
  );
}
