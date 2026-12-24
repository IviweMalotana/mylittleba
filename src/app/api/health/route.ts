import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Lightweight uptime/readiness probe.
 *
 * 200 means the process can reach the database. Queue counters are included
 * for monitoring/alerting; terminal job errors or stale leases are reported as
 * warnings instead of failing the probe, so a single bad historical job cannot
 * put the deployment into a restart loop.
 */
export async function GET(): Promise<NextResponse> {
  const timestamp = new Date().toISOString();
  try {
    const [rows, queued, running, failed, staleRunning] = await Promise.all([
      db.$queryRaw`SELECT 1`,
      db.job.count({ where: { status: "queued" } }),
      db.job.count({ where: { status: "running" } }),
      db.job.count({ where: { status: "error" } }),
      db.job.count({
        where: {
          status: "running",
          OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: new Date() } }],
        },
      }),
    ]);
    void rows;
    const warnings: string[] = [];
    if (staleRunning > 0) warnings.push(`${staleRunning} running job(s) have an expired lease`);
    if (failed > 0) warnings.push(`${failed} job(s) are in a terminal error state`);
    return NextResponse.json(
      {
        ok: true,
        database: "ok",
        queueMode: process.env.EXTERNAL_WORKER === "true" ? "external" : "in-process",
        jobs: { queued, running, failed, staleRunning },
        warnings,
        timestamp,
      },
      { status: 200, headers: { "cache-control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        database: "error",
        timestamp,
      },
      { status: 503, headers: { "cache-control": "no-store" } }
    );
  }
}
