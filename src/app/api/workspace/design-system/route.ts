import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { renderDesignSystemHtml, type DesignSystemTokens } from "@/lib/design-system";

export const dynamic = "force-dynamic";

/** Download / print the workspace's design system as a standalone HTML file. */
export async function GET(req: Request): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const output = await db.workspaceOutput.findUnique({
    where: { companyId_kind: { companyId: user.companyId, kind: "design" } },
    select: { dataJson: true },
  });
  let ds: DesignSystemTokens | null = null;
  try {
    const data = JSON.parse(output?.dataJson || "{}") as { designSystem?: DesignSystemTokens };
    ds = data.designSystem ?? null;
  } catch {
    ds = null;
  }
  if (!ds) return NextResponse.json({ error: "No design system synced yet" }, { status: 404 });
  const html = renderDesignSystemHtml(ds);
  const download = new URL(req.url).searchParams.get("download") === "1";
  const filename = `${(ds.brandName || "design-system").replace(/[^A-Za-z0-9-]+/g, "-")}-design-system.html`;
  return new NextResponse(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-disposition": download
        ? `attachment; filename="${filename}"`
        : `inline; filename="${filename}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
