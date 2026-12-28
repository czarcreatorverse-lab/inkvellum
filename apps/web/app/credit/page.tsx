import type { Metadata } from "next";
import { PageHead } from "@/components/art";
import { CreditDesk } from "@/components/credit-desk";
import { CreditRecord } from "@/components/credit-record";
import { getBorrowApr } from "@/lib/data";

export const metadata: Metadata = { title: "Credit", description: "Let an AI agent borrow USDC on Ink against your Tydro collateral, and build a public credit score." };

export const revalidate = 300; // keeps the borrow rate and due date in the page itself current

export default async function CreditPage() {
  return (
    <div className="wrap">
      <PageHead title="Your AI bill, on credit." motif="credit">
        <p>Back an agent with your Tydro collateral and it can borrow USDC to pay for its own calls. What it repays builds a public score.</p>
      </PageHead>
      <CreditDesk renderedAt={Date.now()} apr={await getBorrowApr()} />
      <CreditRecord />
    </div>
  );
}
