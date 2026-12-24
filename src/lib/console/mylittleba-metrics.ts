import { db } from "../db";
import { env, features } from "../env";
import { getOpsStatus } from "../ops";
import type { ProductMetrics } from "./types";

/**
 * MyLittleBA's own aggregate metrics, collected in-process by the console.
 *
 * This is deliberately counts and money only. The platform admin page already
 * shows the per-customer detail; the console must not duplicate it.
 */

function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export async function gatherMyLittleBAMetrics(now = new Date()): Promise<ProductMetrics> {
  const sinceMonth = monthStart(now);
  const since30 = daysAgo(now, 30);

  const [
    companies,
    members,
    requests30d,
    activeCompanies,
    runs30d,
    statusRows,
    failedJobs,
    monthUsage,
    lifetimeUsage,
    ops,
  ] = await Promise.all([
    db.company.findMany({ select: { id: true } }),
    db.membership.count(),
    db.request.count({ where: { createdAt: { gte: since30 } } }),
    db.request.groupBy({
      by: ["companyId"],
      where: { createdAt: { gte: since30 } },
    }),
    db.agentRun.count({ where: { startedAt: { gte: since30 } } }),
    db.request.groupBy({ by: ["status"], _count: { _all: true } }),
    db.job.count({ where: { status: "error" } }),
    db.aiUsage.aggregate({
      where: { createdAt: { gte: sinceMonth } },
      _sum: { costMicros: true, promptTokens: true, completionTokens: true },
      _count: { _all: true },
    }),
    db.aiUsage.aggregate({
      _sum: { costMicros: true },
    }),
    getOpsStatus(now),
  ]);

  const uptimeOk = ops.uptime.state === "ok";
  const backupOk = ops.backup.state === "ok";

  const statusCounts = new Map(
    statusRows.map((row) => [row.status, row._count._all])
  );

  return {
    product: "MyLittleBA",
    version: 1,
    generatedAt: now.toISOString(),
    revenue: {
      // MyLittleBA is free: no subscriptions, no money.
      currency: "USD",
      mrr: 0,
      arr: 0,
      activeSubscriptions: 0,
      pastDue: 0,
      trialing: companies.length,
      churned30d: 0,
    },
    cost: {
      monthToDateUsd: (monthUsage._sum.costMicros ?? 0) / 1_000_000,
      lifetimeUsd: (lifetimeUsage._sum.costMicros ?? 0) / 1_000_000,
      calls: monthUsage._count._all,
      tokensIn: monthUsage._sum.promptTokens ?? 0,
      tokensOut: monthUsage._sum.completionTokens ?? 0,
    },
    usage: {
      workspaces: companies.length,
      activeWorkspaces: activeCompanies.length,
      members,
      requests30d,
      runs30d,
    },
    pipeline: {
      awaitingApproval: statusCounts.get("AWAITING_APPROVAL") ?? 0,
      readyForDev: statusCounts.get("READY_FOR_DEV") ?? 0,
      failedJobs,
    },
    health: {
      ok: features.ai && uptimeOk && backupOk,
      checks: {
        database: true,
        aiProvider: features.ai,
        uptimeMonitor: uptimeOk,
        offsiteBackups: backupOk,
      },
    },
    links: {
      app: env.BA_APP_URL,
      admin: `${env.BA_APP_URL.replace(/\/$/, "")}/admin`,
    },
  };
}
