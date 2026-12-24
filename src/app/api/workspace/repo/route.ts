import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { chooseWorkspaceRepo } from "@/app/actions/workspace";

export const dynamic = "force-dynamic";

/**
 * Stable POST endpoint for picking/changing the workspace's single repository.
 * Kept as a route (not a hashed server action) so open tabs work across deploys.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const form = await req.formData();
  const nextRaw = String(form.get("next") ?? "/settings");
  const next = safeNext(nextRaw, "/settings");
  await chooseWorkspaceRepo(form);
  revalidatePath("/settings");
  revalidatePath("/onboarding");
  revalidatePath("/dashboard");
  return NextResponse.redirect(new URL(next, env.APP_URL), 303);
}
