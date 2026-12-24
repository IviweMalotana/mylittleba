import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { runCodeSync } from "@/lib/sync";

export const dynamic = "force-dynamic";

/** Sync/resync the repository code snapshot from the Settings connection. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
  if (!can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/settings?code=forbidden", env.APP_URL), 303);
  }
  const form = await req.formData();
  const nextRaw = String(form.get("next") ?? "/settings");
  const next = safeNext(nextRaw, "/settings");
  try {
    await runCodeSync(user.companyId);
    revalidatePath("/settings");
    revalidatePath("/dashboard");
    return NextResponse.redirect(new URL(`${next}?code=synced`, env.APP_URL), 303);
  } catch {
    return NextResponse.redirect(new URL(`${next}?code=error`, env.APP_URL), 303);
  }
}
