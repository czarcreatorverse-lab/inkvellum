import type { Metadata } from "next";
import { PageHead } from "@/components/art";
import { Calculator } from "@/components/calculator";
import { getCatalog, getMarkets } from "@/lib/data";

export const metadata: Metadata = { title: "Yield", description: "See how many AI calls a stablecoin deposit's Tydro interest would cover each day." };
export const revalidate = 60;

export default async function YieldPage() {
  const [{ models }, markets] = await Promise.all([getCatalog(), getMarkets()]);
  return (
    <div className="wrap">
      <PageHead title="Zero-burn compute" motif="yield">
        <p>Deposit stablecoins, let Tydro interest pay for inference, and take your deposit back when you like. Try the numbers.</p>
      </PageHead>
      <Calculator models={models} markets={markets} />
    </div>
  );
}
