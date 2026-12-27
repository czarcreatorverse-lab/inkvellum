import type { Metadata } from "next";
import { Calculator } from "@/components/calculator";
import { getCatalog, getMarkets } from "@/lib/data";

export const metadata: Metadata = { title: "Yield", description: "See how many AI calls a stablecoin deposit's Tydro interest would cover each day." };
export const revalidate = 60;

export default async function YieldPage() {
  const [{ models }, markets] = await Promise.all([getCatalog(), getMarkets()]);
  return (
    <div className="wrap py-14 md:py-20">
      <h1>Zero-burn compute</h1>
      <p className="mt-6 max-w-[58ch] text-lg">Deposit stablecoins, let Tydro interest pay for inference, and take your deposit back when you like. Try the numbers.</p>
      <Calculator models={models} markets={markets} />
    </div>
  );
}
