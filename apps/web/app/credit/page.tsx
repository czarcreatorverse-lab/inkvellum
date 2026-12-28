import type { Metadata } from "next";
import { PageHead } from "@/components/art";
import { CreditDesk } from "@/components/credit-desk";
import { CreditRecord } from "@/components/credit-record";

export const metadata: Metadata = { title: "Credit", description: "Borrow USDC for AI inference on Ink, repay on your terms, and build a public credit score." };

export const revalidate = 3600; // keeps the due date in the page itself current

export default function CreditPage() {
  return (
    <div className="wrap">
      <PageHead title="Your AI bill, on credit." motif="credit">
        <p>Borrow USDC straight into an agent’s AI balance, and repay it onchain. Every loan is fully backed, and every repayment builds a public score.</p>
      </PageHead>
      <CreditDesk renderedAt={Date.now()} />
      <CreditRecord />
    </div>
  );
}
