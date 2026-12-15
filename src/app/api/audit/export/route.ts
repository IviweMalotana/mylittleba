import { NextResponse, type NextRequest } from "next/server";
import { can, getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Upper bound so a large workspace cannot trigger a multi-gigabyte download. */
const MAX_ROWS = 5000;

type AuditType = "pipeline";

/** Quote a CSV field only when it needs it, doubling embedded quotes. */
function csvField(value: string | null | undefined): string {
  let text = value ?? "";
  // Spreadsheet apps treat leading = + - @ (and tab/CR) as formulas. Prefix
  // with an apostrophe so audit text can never execute as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function csvRow(cells: Array<string | null | undefined>): string {
  return cells.map(csvField).join(",");
}

function csvResponse(type: AuditType, rows: string[]): NextResponse {
  const date = new Date().toISOString().slice(0, 10);
  const body = `${rows.join("\r\n")}\r\n`;

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="MyLittleBA-audit-${type}-${date}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * Company-scoped pipeline audit export.
 *
 * Raw event payloads are deliberately left out so internal detail and customer
 * data are not widened.
 */
export async function GET(_req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!can.manageCompany(user.role)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const events = await db.pipelineEvent.findMany({
    where: { request: { companyId: user.companyId } },
    orderBy: { createdAt: "desc" },
    take: MAX_ROWS,
    select: {
      stage: true,
      level: true,
      message: true,
      createdAt: true,
      request: { select: { id: true, title: true } },
    },
  });

  const rows = [
    csvRow(["time", "stage", "level", "request", "request_id", "message"]),
    ...events.map((event) =>
      csvRow([
        event.createdAt.toISOString(),
        event.stage,
        event.level,
        event.request.title,
        event.request.id,
        event.message,
      ])
    ),
  ];

  return csvResponse("pipeline", rows);
}
