import { db } from "./db";

/**
 * Operational telemetry shared by the platform console and /admin.
 * Pure status/freshness helpers live here so they can be unit-tested without
 * importing the database.
 */

export type OpsState = "ok" | "fail" | "stale" | "missing";

export interface OpsCheckRow {
  kind: string;
  status: string;
  source: string;
  summary: string;
  detail: string | null;
  checkedAt: Date;
}

export interface OpsKindStatus {
  state: OpsState;
  label: string;
  check: OpsCheckRow | null;
  ageMinutes: number | null;
  lastOkAt: string | null;
}

/** How long after the last check a monitor is considered stale. */
export const OPS_MAX_AGE_MINUTES: Record<string, number> = {
  uptime: 45, // GitHub Actions runs every 15 minutes
  backup: 36 * 60, // daily backup, with a 12-hour grace window
  restore_drill: 45 * 24 * 60, // monthly-ish
};

export function opsFreshness(
  status: string,
  checkedAt: Date | string,
  now: Date,
  maxAgeMinutes: number
): OpsState {
  if (status !== "ok") return "fail";
  const at = checkedAt instanceof Date ? checkedAt : new Date(checkedAt);
  const ageMs = now.getTime() - at.getTime();
  if (!Number.isFinite(ageMs) || ageMs > maxAgeMinutes * 60_000) return "stale";
  return "ok";
}

export function opsLabel(state: OpsState): string {
  if (state === "ok") return "Healthy";
  if (state === "fail") return "Failed";
  if (state === "stale") return "Stale";
  return "Not reported yet";
}

export async function latestOpsCheck(kind: string): Promise<OpsCheckRow | null> {
  try {
    return await db.opsCheck.findFirst({
      where: { kind },
      orderBy: { checkedAt: "desc" },
    });
  } catch {
    return null;
  }
}

async function latestOpsSuccess(kind: string): Promise<OpsCheckRow | null> {
  try {
    return await db.opsCheck.findFirst({
      where: { kind, status: "ok" },
      orderBy: { checkedAt: "desc" },
    });
  } catch {
    return null;
  }
}

async function statusFor(
  kind: string,
  now: Date,
  maxAgeMinutes = OPS_MAX_AGE_MINUTES[kind] ?? 60
): Promise<OpsKindStatus> {
  const [check, lastOk] = await Promise.all([latestOpsCheck(kind), latestOpsSuccess(kind)]);
  if (!check) {
    return {
      state: "missing",
      label: opsLabel("missing"),
      check: null,
      ageMinutes: null,
      lastOkAt: lastOk ? lastOk.checkedAt.toISOString() : null,
    };
  }
  const state = opsFreshness(check.status, check.checkedAt, now, maxAgeMinutes);
  const ageMinutes = Math.max(
    0,
    Math.round((now.getTime() - check.checkedAt.getTime()) / 60_000)
  );
  return {
    state,
    label: opsLabel(state),
    check,
    ageMinutes,
    lastOkAt: lastOk ? lastOk.checkedAt.toISOString() : null,
  };
}

export async function getOpsStatus(now = new Date()): Promise<{
  uptime: OpsKindStatus;
  backup: OpsKindStatus;
  restoreDrill: OpsKindStatus;
}> {
  const [uptime, backup, restoreDrill] = await Promise.all([
    statusFor("uptime", now),
    statusFor("backup", now),
    statusFor("restore_drill", now),
  ]);
  return { uptime, backup, restoreDrill };
}

export function parseOpsDetail(detail: string | null): Record<string, unknown> {
  if (!detail) return {};
  try {
    const parsed = JSON.parse(detail) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
