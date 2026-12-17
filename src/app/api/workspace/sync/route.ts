import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { enqueueSyncStep, isSyncKind } from "@/lib/sync";

export const dynamic = "force-dynamic";

/**
 * Plain POST endpoint for Start/Resync buttons. Using a stable route (instead
 * of a hashed server action) means an already-open tab keeps working after a
 * new deployment; a stale tab only needs a refresh, never a broken click.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
  if (!can.runPipeline(user.role)) {
    return NextResponse.redirect(new URL("/dashboard?sync=forbidden", env.APP_URL), 303);
  }
  const form = await req.formData();
  const kind = String(form.get("kind") ?? "");
  const nextRaw = String(form.get("next") ?? "/dashboard");
  const next = /^\/(?!\/)/.test(nextRaw) ? nextRaw : "/dashboard";
  if (!isSyncKind(kind)) {
    return NextResponse.redirect(new URL("/dashboard", env.APP_URL), 303);
  }
  const result = await enqueueSyncStep(user.companyId, kind);
  revalidatePath("/dashboard");
  if (result.error) {
    return NextResponse.redirect(
      new URL(`/dashboard?sync=${encodeURIComponent(result.error)}`, env.APP_URL),
      303
    );
  }
  return NextResponse.redirect(new URL(next, env.APP_URL), 303);
}
