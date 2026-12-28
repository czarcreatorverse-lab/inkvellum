"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";

function Reader({ onRead }: { onRead: (params: URLSearchParams) => void }) {
  const query = useSearchParams().toString();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => onRead(new URLSearchParams(query)), [query]);
  return null;
}

/** Hands over the query string once the page is running. Everything around it is still rendered on the server. */
export const Params = (props: { onRead: (params: URLSearchParams) => void }) => <Suspense><Reader {...props} /></Suspense>;
