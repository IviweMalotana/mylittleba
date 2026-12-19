import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { unsyncWorkspace } from "@/lib/sync";

export const dynamic = "force-dynamic";

/** Plain POST endpoint so Unsync works even from a tab opened before a deploy. */
export async function POST(_req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
  if (!can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/settings?code=forbidden#github", env.APP_URL), 303);
  }
  await unsyncWorkspace(user.companyId);
  revalidatePath("/settings");
  revalidatePath("/dashboard");
  revalidatePath("/requests");
  revalidatePath("/", "layout");
  return NextResponse.redirect(new URL("/settings?code=unsynced#github", env.APP_URL), 303);
}
