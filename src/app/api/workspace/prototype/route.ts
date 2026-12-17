import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Serve the Workspace's synced design prototype (deterministic HTML built from
 * the repository scan) to its own workspace only, with a deny-all CSP.
 */
export async function GET(): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const output = await db.workspaceOutput.findUnique({
    where: { companyId_kind: { companyId: user.companyId, kind: "design" } },
    select: { dataJson: true },
  });
  let html = "";
  try {
    const data = JSON.parse(output?.dataJson || "{}") as { prototypeHtml?: string };
    html = typeof data.prototypeHtml === "string" ? data.prototypeHtml : "";
  } catch {
    html = "";
  }
  if (!html) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return new NextResponse(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-ancestors 'self'; form-action 'none'; base-uri 'none';",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}
