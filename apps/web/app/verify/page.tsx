import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHead } from "@/components/art";
import { Verifier } from "@/components/verifier";

export const metadata: Metadata = { title: "Verify a receipt", description: "Check a Vellum Ink receipt's signature, token counts and payment." };

export default function VerifyPage() {
  return (
    <div className="wrap">
      <PageHead title="Verify a receipt" motif="verify">
        <p>Paste a receipt ID, or the contents of an <code className="font-mono text-base">X-Inference-Receipt</code> header. Your browser checks the signature, then looks up the payment on Ink.</p>
      </PageHead>
      <Suspense><Verifier /></Suspense>
    </div>
  );
}
