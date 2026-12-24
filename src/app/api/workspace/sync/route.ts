import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { enqueueSyncStep, enqueueWorkspaceSync, isSyncKind } from "@/lib/sync";

export const dynamic = "force-dynamic";

/**
 * Plain POST endpoint for Sync everything and for legacy per-step Resync
 * buttons. Using a stable route (instead of a hashed server action) means an
 * already-open tab keeps working after a new deployment.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
  if (!can.runPipeline(user.role) && !can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/dashboard?sync=forbidden", env.APP_URL), 303);
  }
  const form = await req.formData();
  const mode = String(form.get("mode") ?? "");
  const nextRaw = String(form.get("next") ?? "/settings");
  const next = safeNext(nextRaw, "/settings");
  if (mode === "all") {
    const result = await enqueueWorkspaceSync(user.companyId);
    revalidatePath("/settings");
    revalidatePath("/dashboard");
    if (result.error) {
      return NextResponse.redirect(
        new URL(`/settings?sync=${encodeURIComponent(result.error)}#sync`, env.APP_URL),
        303
      );
    }
    return NextResponse.redirect(new URL(next, env.APP_URL), 303);
  }
  if (!can.runPipeline(user.role)) {
    return NextResponse.redirect(new URL("/dashboard?sync=forbidden", env.APP_URL), 303);
  }
  const kind = String(form.get("kind") ?? "");
  if (!isSyncKind(kind)) {
    return NextResponse.redirect(new URL("/dashboard", env.APP_URL), 303);
  }
  const result = await enqueueSyncStep(user.companyId, kind);
  revalidatePath("/dashboard");
  revalidatePath("/settings");
  if (result.error) {
    return NextResponse.redirect(
      new URL(`/settings?sync=${encodeURIComponent(result.error)}#sync`, env.APP_URL),
      303
    );
  }
  return NextResponse.redirect(new URL(next, env.APP_URL), 303);
}
