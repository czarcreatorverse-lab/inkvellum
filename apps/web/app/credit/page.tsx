import type { Metadata } from "next";
import { Suspense } from "react";
import { CreditDesk } from "@/components/credit-desk";
import { CreditRecord } from "@/components/credit-record";

export const metadata: Metadata = { title: "Credit", description: "Borrow USDC for AI inference on Ink, repay on your terms, and build a public credit score." };

export default function CreditPage() {
  return (
    <div className="wrap py-14 md:py-20">
      <h1>Your AI bill, on credit.</h1>
      <p className="mt-6 max-w-[58ch] text-lg">Borrow USDC straight into an agent’s AI balance, and repay it onchain. Every loan is fully backed, and every repayment builds a public score.</p>
      <CreditDesk />
      <Suspense><CreditRecord /></Suspense>
    </div>
  );
}
