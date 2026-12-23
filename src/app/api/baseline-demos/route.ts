import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Serve a versioned baseline demo captured by Sync design. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const v = Number(req.nextUrl.searchParams.get("v") ?? "");
  const demo = await db.baselineDemo.findFirst({
    where: {
      companyId: user.companyId,
      ...(Number.isFinite(v) && v > 0 ? { version: v } : {}),
    },
    orderBy: { version: "desc" },
    select: { html: true, version: true },
  });
  if (!demo) {
    return NextResponse.json({ error: "No baseline screenshot gallery has been captured yet." }, { status: 404 });
  }
  return new NextResponse(demo.html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-baseline-demo-version": String(demo.version),
      "content-security-policy":
        "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
    },
  });
}
