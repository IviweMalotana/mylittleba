"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/**
 * While a process blueprint is generating in the background, poll the server
 * component so the page updates as soon as the blueprint is saved. Stops after
 * about 6 minutes or when unmounted.
 */
export function BlueprintAutoRefresh({ intervalMs = 4000, maxMs = 360000 }: { intervalMs?: number; maxMs?: number }) {
  const router = useRouter();
  const started = useRef(0);

  useEffect(() => {
    started.current = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started.current > maxMs) {
        clearInterval(timer);
        return;
      }
      router.refresh();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [router, intervalMs, maxMs]);

  return (
    <span className="pa-refresh-note small muted" aria-live="polite">
      This page updates automatically when the blueprint is ready.
    </span>
  );
}
