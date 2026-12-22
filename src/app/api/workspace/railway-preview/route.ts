import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";

export const dynamic = "force-dynamic";

/**
 * Save the workspace's Railway preview-environment connection. The token is
 * write-only (blank keeps the existing encrypted token) and is used to clone
 * the production environment into baseline and feature-version environments.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
  if (!can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/settings?error=forbidden", env.APP_URL), 303);
  }
  const form = await req.formData();
  const tokenInput = String(form.get("railwayToken") ?? "").trim();
  const projectId = String(form.get("railwayProjectId") ?? "").trim() || null;
  const serviceId = String(form.get("railwayServiceId") ?? "").trim() || null;
  const clear = form.get("clearRailway") === "on";
  const existing = await db.company.findUnique({
    where: { id: user.companyId },
    select: { railwayTokenCipher: true, railwayProductionEnvironmentId: true },
  });
  const tokenCipher = clear
    ? null
    : tokenInput
      ? encryptSecret(tokenInput)
      : existing?.railwayTokenCipher ?? null;
  const keepIds = !clear && (projectId || serviceId);
  await db.company.update({
    where: { id: user.companyId },
    data: {
      railwayTokenCipher: tokenCipher,
      railwayProjectId: clear ? null : projectId,
      railwayServiceId: clear ? null : serviceId,
      // Changing project/service invalidates any cached production environment id.
      railwayProductionEnvironmentId: keepIds ? existing?.railwayProductionEnvironmentId ?? null : null,
    },
  });
  const { ensureRailwayPreviewConfig } = await import("@/lib/railway-preview");
  const result = await ensureRailwayPreviewConfig(user.companyId).catch((error) => ({
    configured: false,
    reason: (error as Error).message,
  }));
  revalidatePath("/settings");
  revalidatePath("/design");
  const message = result.configured ? "saved" : `invalid:${(result.reason ?? "check Railway settings").slice(0, 180)}`;
  return NextResponse.redirect(
    new URL(`/settings?railway=${encodeURIComponent(message)}#railway-preview`, env.APP_URL),
    303
  );
}
