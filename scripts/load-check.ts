/**
 * Small concurrency/load smoke check for a running deployment.
 *
 * Usage:
 *   LOAD_BASE_URL=https://... npx tsx scripts/load-check.ts
 *   LOAD_CONCURRENCY=25 LOAD_REQUESTS=200 ...
 *
 * Fires concurrent requests at /api/health and the login page and fails on any
 * 5xx, network error, or a health response that is not `{ ok: true }`. This is
 * a smoke check, not a full capacity benchmark.
 */

import { loadLocalEnv } from "./load-env";

loadLocalEnv();

const BASE = (process.env.LOAD_BASE_URL || process.env.E2E_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const CONCURRENCY = Math.max(1, Number(process.env.LOAD_CONCURRENCY || 20));
const TOTAL = Math.max(CONCURRENCY, Number(process.env.LOAD_REQUESTS || 100));
const TIMEOUT_MS = Math.max(1_000, Number(process.env.LOAD_TIMEOUT_MS || 15_000));

type Result = { path: string; status: number; ok: boolean; ms: number; error?: string };

async function once(index: number): Promise<Result> {
  const path = index % 4 === 0 ? "/login" : "/api/health";
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, {
      cache: "no-store",
      redirect: "follow",
      signal: controller.signal,
    });
    let ok = res.status >= 200 && res.status < 400;
    if (path === "/api/health" && res.ok) {
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; database?: string };
      ok = body.ok === true && body.database === "ok";
    } else {
      await res.arrayBuffer().catch(() => null);
    }
    return { path, status: res.status, ok, ms: Date.now() - started };
  } catch (err) {
    return {
      path,
      status: 0,
      ok: false,
      ms: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function main() {
  console.log(`Load smoke: ${TOTAL} requests, concurrency ${CONCURRENCY}, target ${BASE}\n`);
  const results: Result[] = [];
  let next = 0;
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (true) {
      const index = next++;
      if (index >= TOTAL) return;
      results.push(await once(index));
    }
  });
  const started = Date.now();
  await Promise.all(workers);
  const elapsedMs = Date.now() - started;

  const failed = results.filter((r) => !r.ok);
  const latencies = results.map((r) => r.ms);
  const byStatus = new Map<number, number>();
  for (const r of results) byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);

  console.log(`completed in ${elapsedMs}ms (${(TOTAL / (elapsedMs / 1000 || 1)).toFixed(1)} req/s)`);
  console.log(`latency ms: p50=${percentile(latencies, 50)} p95=${percentile(latencies, 95)} max=${percentile(latencies, 100)}`);
  console.log("status counts:", [...byStatus.entries()].map(([s, n]) => `${s || "ERR"}=${n}`).join(" "));
  if (failed.length > 0) {
    console.error("failures:", failed.slice(0, 5).map((f) => `${f.path} status=${f.status} ${f.error ?? ""}`).join(" | "));
    process.exit(1);
  }
  console.log("\nPASSED: concurrent load smoke check.");
}

main().catch((err) => {
  console.error("Load smoke crashed:", err);
  process.exit(1);
});
