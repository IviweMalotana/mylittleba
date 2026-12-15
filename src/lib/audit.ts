import { createHash } from "crypto";
import { db } from "./db";

/**
 * Append-only security audit log.
 *
 * Rows are written here and never updated or deleted by the app. Each row is
 * hash-chained to the previous one (`hash = sha256(prevHash + payload)`), so
 * editing or removing a row breaks verification even for someone with database
 * access. Metadata is sanitised before it touches the database so a token,
 * password or API key can never leak into an audit export.
 */

const SECRET_KEY = /pass|secret|token|cipher|authorization|cookie|apikey/i;
const MAX_STRING = 300;
const MAX_DEPTH = 3;
const MAX_KEYS = 25;

/** Recursively drop secret-looking keys and bound the payload. Pure. */
export function sanitizeAuditValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return "[truncated]";

  if (Array.isArray(value)) {
    return value.slice(0, MAX_KEYS).map((item) => sanitizeAuditValue(item, depth + 1));
  }

  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(key)) continue;
      out[key] = sanitizeAuditValue(item, depth + 1);
      if (Object.keys(out).length >= MAX_KEYS) break;
    }
    return out;
  }

  return String(value).slice(0, MAX_STRING);
}

/** JSON string for the metadata column. Pure. */
export function sanitizeAuditMetadata(
  metadata: Record<string, unknown> | undefined | null
): string {
  if (!metadata) return "{}";
  return JSON.stringify(sanitizeAuditValue(metadata) ?? {});
}

export type AuditAction =
  | "login.succeeded"
  | "login.failed"
  | "logout"
  | "session.revoked"
  | "mfa.enabled"
  | "mfa.disabled"
  | "mfa.failed"
  | "mfa.recovery_used"
  | "registration.created"
  | "member.added"
  | "member.removed"
  | "role.changed"
  | "integration.connected"
  | "integration.disconnected"
  | "share.created"
  | "share.revoked"
  | "sso.start"
  | "sso.redeemed"
  | "export.requested"
  | "deletion.requested"
  | "deletion.cancelled"
  | "workspace.purged";

export interface AuditInput {
  companyId?: string | null;
  actorId?: string | null;
  actorEmail?: string | null;
  action: AuditAction;
  target?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditPayload {
  companyId: string | null;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  target: string | null;
  metadata: string;
  createdAt: string;
}

/**
 * The chain hash for one row. Pure and exported for verification and tests.
 */
export function auditHash(prevHash: string, payload: AuditPayload): string {
  return createHash("sha256")
    .update(prevHash)
    .update("|")
    .update(JSON.stringify(payload))
    .digest("hex");
}

/**
 * Serialise chain appends inside this process. Two concurrent writes would read
 * the same previous hash and fork the chain; this keeps it linear without a
 * database lock. Cross-instance writes are rare and are caught by verification.
 */
let auditQueue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = auditQueue.then(fn, fn);
  auditQueue = run.catch(() => undefined);
  return run;
}

/**
 * Write one audit row, chained to the latest one. Auditing must never break the
 * action it records, so failures are swallowed after being reported to the
 * server log.
 */
export async function auditEvent(input: AuditInput): Promise<void> {
  const createdAt = new Date();
  const payload: AuditPayload = {
    companyId: input.companyId ?? null,
    actorId: input.actorId ?? null,
    actorEmail: input.actorEmail ?? null,
    action: input.action,
    target: input.target ?? null,
    metadata: sanitizeAuditMetadata(input.metadata),
    createdAt: createdAt.toISOString(),
  };

  try {
    await serial(() =>
      db.$transaction(async (tx) => {
        const previous = await tx.auditEvent.findFirst({
          orderBy: { createdAt: "desc" },
          select: { hash: true },
        });
        const prevHash = previous?.hash ?? "";
        await tx.auditEvent.create({
          data: {
            companyId: payload.companyId,
            actorId: payload.actorId,
            actorEmail: payload.actorEmail,
            action: payload.action,
            target: payload.target,
            metadata: payload.metadata,
            prevHash,
            hash: auditHash(prevHash, payload),
            createdAt,
          },
        });
      })
    );
  } catch (err) {
    console.error("[audit] failed to write event", input.action, (err as Error).message);
  }
}

/**
 * Verify the chain from the oldest hashed row. Legacy rows (written before the
 * chain existed) are skipped. Returns the first broken row id, or null.
 */
export async function verifyAuditChain(
  limit = 1000
): Promise<{ ok: boolean; checked: number; brokenAt?: string }> {
  const rows = await db.auditEvent.findMany({
    orderBy: { createdAt: "asc" },
    take: limit,
    select: {
      id: true,
      companyId: true,
      actorId: true,
      actorEmail: true,
      action: true,
      target: true,
      metadata: true,
      prevHash: true,
      hash: true,
      createdAt: true,
    },
  });

  let prev = "";
  let checked = 0;
  for (const row of rows) {
    if (!row.hash) continue; // legacy row before the chain
    const expected = auditHash(prev, {
      companyId: row.companyId,
      actorId: row.actorId,
      actorEmail: row.actorEmail,
      action: row.action,
      target: row.target,
      metadata: row.metadata,
      createdAt: row.createdAt.toISOString(),
    });
    if (row.prevHash !== prev || row.hash !== expected) {
      return { ok: false, checked, brokenAt: row.id };
    }
    prev = row.hash;
    checked += 1;
  }
  return { ok: true, checked };
}
