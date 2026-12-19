import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Serve the latest speculatively-generated feature demo for a request.
 *
 * The HTML comes from the baseline design snapshot plus the request's proposed
 * changes. It is untrusted: served with a deny-all CSP (inline styles/scripts
 * and data: screenshots only) and expected to be opened in a sandboxed iframe
 * without allow-same-origin. It never touches the repository or deployment.
 */
export async function GET(
  req: Request,
  props: { params: Promise<{ requestId: string }> }
): Promise<NextResponse> {
  const params = await props.params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const v = Number(new URL(req.url).searchParams.get("v") ?? "");

  const demo = await db.featureDemo.findFirst({
    where: {
      requestId: params.requestId,
      companyId: user.companyId,
      ...(Number.isFinite(v) && v > 0 ? { version: v } : {}),
    },
    orderBy: { version: "desc" },
    select: { html: true, version: true },
  });
  if (!demo) {
    return NextResponse.json({ error: "No feature demo has been generated for this request yet." }, { status: 404 });
  }

  return new NextResponse(demo.html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-feature-demo-version": String(demo.version),
      "content-security-policy":
        "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
    },
  });
}
