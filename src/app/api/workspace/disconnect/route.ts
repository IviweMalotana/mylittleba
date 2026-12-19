import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { db } from "@/lib/db";
import { isWorkspaceSynced, resetWorkspaceOutputs } from "@/lib/sync";

export const dynamic = "force-dynamic";

/** Plain POST endpoint for Disconnect GitHub (requires the workspace unsynced). */
export async function POST(_req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
  if (!can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/settings?code=forbidden#github", env.APP_URL), 303);
  }
  if (await isWorkspaceSynced(user.companyId)) {
    return NextResponse.redirect(new URL("/settings?code=unsync-first#github", env.APP_URL), 303);
  }
  await db.company.update({
    where: { id: user.companyId },
    data: {
      githubConnected: false,
      githubLogin: null,
      githubAvatarUrl: null,
      githubAccessToken: null,
      githubRefreshToken: null,
      githubTokenExpiresAt: null,
      githubDefaultRepo: null,
    },
  });
  await db.repo.updateMany({
    where: { companyId: user.companyId },
    data: { isDefault: false },
  });
  await db.repoPreview.deleteMany({ where: { companyId: user.companyId } }).catch(() => null);
  await resetWorkspaceOutputs(user.companyId);
  revalidatePath("/settings");
  revalidatePath("/dashboard");
  revalidatePath("/integrations");
  revalidatePath("/requests");
  revalidatePath("/", "layout");
  return NextResponse.redirect(new URL("/settings?code=disconnected#github", env.APP_URL), 303);
}
