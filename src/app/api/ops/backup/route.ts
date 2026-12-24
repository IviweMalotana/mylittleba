import crypto from "crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { verifyBearer } from "@/lib/console/signature";
import { db } from "@/lib/db";
import { buildLogicalBackup } from "@/lib/ops-backup";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Protected logical backup download for the daily offsite backup workflow.
 * Generates the same JSON format `scripts/db-backup.ts` restores, records an
 * OpsCheck row, and returns the file with integrity headers.
 */
async function handle(request: Request) {
  const secret = env.OPS_INGEST_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "ops backup not configured" }, { status: 503 });
  }
  if (!verifyBearer(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const started = Date.now();
    const backup = await buildLogicalBackup();
    const fileSha256 = crypto.createHash("sha256").update(backup.json).digest("hex");
    const mb = (backup.bytes / (1024 * 1024)).toFixed(1);
    await db.opsCheck
      .create({
        data: {
          kind: "backup",
          status: "ok",
          source: "app",
          summary: `Logical backup generated: ${backup.rows} rows, ${mb} MB`,
          detail: JSON.stringify({
            fileSha256,
            payloadSha256: backup.sha256,
            rows: backup.rows,
            tables: backup.tables,
            bytes: backup.bytes,
            durationMs: Date.now() - started,
          }),
        },
      })
      .catch(() => null);

    const stamp = backup.createdAt.replace(/[:.]/g, "-");
    return new NextResponse(backup.json, {
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-disposition": `attachment; filename="mylittleba-backup-${stamp}.json"`,
        "cache-control": "no-store",
        "x-backup-sha256": fileSha256,
        "x-backup-payload-sha256": backup.sha256,
        "x-backup-rows": String(backup.rows),
        "x-backup-tables": String(backup.tables),
      },
    });
  } catch (error) {
    const message = (error as Error).message || "backup failed";
    await db.opsCheck
      .create({
        data: {
          kind: "backup",
          status: "fail",
          source: "app",
          summary: `Logical backup failed: ${message}`.slice(0, 500),
        },
      })
      .catch(() => null);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
