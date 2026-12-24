import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { verifyBearer } from "@/lib/console/signature";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const KINDS = new Set(["uptime", "backup", "restore_drill"]);

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * Authenticated report sink for the external GitHub Actions ops workflows.
 * Body: { kind, status: "ok"|"fail", summary?, detail?, source?, checkedAt? }
 */
export async function POST(request: Request) {
  const secret = env.OPS_INGEST_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "ops reporting not configured" }, { status: 503 });
  }
  if (!verifyBearer(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "invalid json" }, { status: 400 });

  const kind = clip(body.kind, 40);
  if (!KINDS.has(kind)) {
    return NextResponse.json({ error: "unknown kind" }, { status: 400 });
  }
  const status = body.status === "ok" ? "ok" : body.status === "fail" ? "fail" : "";
  if (!status) return NextResponse.json({ error: "status must be ok or fail" }, { status: 400 });

  const checkedAtRaw = typeof body.checkedAt === "string" ? new Date(body.checkedAt) : null;
  const checkedAt =
    checkedAtRaw && Number.isFinite(checkedAtRaw.getTime()) ? checkedAtRaw : new Date();
  let detail: string | null = null;
  if (typeof body.detail === "string") detail = body.detail.slice(0, 4000);
  else if (body.detail !== undefined && body.detail !== null) {
    detail = JSON.stringify(body.detail).slice(0, 4000);
  }

  try {
    const row = await db.opsCheck.create({
      data: {
        kind,
        status,
        source: clip(body.source, 60) || "external",
        summary: clip(body.summary, 500),
        detail,
        checkedAt,
      },
    });
    return NextResponse.json(
      { ok: true, id: row.id, kind: row.kind, status: row.status, checkedAt: row.checkedAt.toISOString() },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (error) {
    return NextResponse.json(
      { error: (error as Error).message || "could not record ops check" },
      { status: 500 }
    );
  }
}
