import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { logEvent } from "@/lib/agents/orchestrator";
import { listCompanyRepos } from "@/lib/repos";
import { deletionBlockMessage } from "@/lib/company-deletion";
import { beginDiscovery } from "@/lib/discovery-service";
import { classifyIntake } from "@/lib/intake";

export const dynamic = "force-dynamic";

/** Stable POST endpoint for filing a new feature request from the Workspace chat. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);

  const deletionBlock = await deletionBlockMessage(user.companyId);
  if (deletionBlock) {
    return NextResponse.redirect(
      new URL(`/dashboard?error=${encodeURIComponent(deletionBlock)}`, env.APP_URL),
      303
    );
  }
  const { syncBlockMessage } = await import("@/lib/sync");
  const syncBlock = await syncBlockMessage(user.companyId);
  if (syncBlock) {
    return NextResponse.redirect(
      new URL(`/dashboard?error=${encodeURIComponent(syncBlock)}`, env.APP_URL),
      303
    );
  }

  const form = await req.formData();
  const title = String(form.get("title") ?? "").trim();
  const description = String(form.get("description") ?? "").trim();
  const repoRaw = String(form.get("repoFullName") ?? "").trim();
  if (title.length < 4) {
    return NextResponse.redirect(
      new URL(`/dashboard?error=${encodeURIComponent("Give the request a clear title.")}`, env.APP_URL),
      303
    );
  }
  if (description.length < 10) {
    return NextResponse.redirect(
      new URL(
        `/dashboard?error=${encodeURIComponent("Add a bit more detail so the agent can work.")}`,
        env.APP_URL
      ),
      303
    );
  }
  const intake = classifyIntake(description);
  if (intake.kind !== "change") {
    return NextResponse.redirect(
      new URL(`/dashboard?error=${encodeURIComponent(intake.message)}`, env.APP_URL),
      303
    );
  }

  let repoFullName: string | null = null;
  if (repoRaw) {
    const repos = await listCompanyRepos(user.companyId);
    if (repos.some((repo) => repo.fullName === repoRaw)) repoFullName = repoRaw;
  }

  const request = await db.request.create({
    data: {
      title: title.slice(0, 500),
      description: description.slice(0, 8000),
      priority: "normal",
      repoFullName,
      companyId: user.companyId,
      createdById: user.id,
      status: "DISCOVERY",
      discoveryState: "capturing",
    },
  });
  await logEvent(request.id, "intake", `Request filed by ${user.name ?? user.email}.`);
  await logEvent(
    request.id,
    "discovery",
    "Starting the senior-BA interview before any change pack is generated."
  );
  try {
    await beginDiscovery(request.id, user.companyId);
  } catch (err) {
    await logEvent(
      request.id,
      "discovery",
      `Could not start the interview automatically: ${(err as Error).message}`,
      undefined,
      "warn"
    );
  }

  revalidatePath("/dashboard");
  const next = String(form.get("next") ?? "");
  return NextResponse.redirect(
    new URL(
      next === "dashboard" ? `/dashboard?feature=${request.id}` : `/requests/${request.id}`,
      env.APP_URL
    ),
    303
  );
}
