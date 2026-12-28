import type { Metadata } from "next";
import { Suspense } from "react";
import { Verifier } from "@/components/verifier";

export const metadata: Metadata = { title: "Verify a receipt", description: "Check a Vellum Ink receipt's signature, token counts and payment." };

export default function VerifyPage() {
  return (
    <div className="wrap max-w-3xl py-14 md:py-20">
      <h1>Verify a receipt</h1>
      <p className="mt-6 max-w-[58ch] text-lg">Paste a receipt ID, or the contents of an <code className="font-mono text-base">X-Inference-Receipt</code> header. The signature is checked in your browser.</p>
      <Suspense><Verifier /></Suspense>
    </div>
  );
}
