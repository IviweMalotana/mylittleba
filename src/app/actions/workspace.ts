"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { decryptSecret } from "@/lib/crypto";
import { listUserRepos } from "@/lib/github";
import { normalizeRepoFullName } from "@/lib/repos";
import { addCompanyRepo, setCompanyDefaultRepo } from "@/lib/repos";
import { enqueueSyncStep, isSyncKind } from "@/lib/sync";

/**
 * The workspace has one repository for now. Picking it is a one-time action
 * from onboarding or Settings; switching is intentionally not exposed yet.
 */
export async function chooseWorkspaceRepo(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) return;
  const fullName = normalizeRepoFullName(String(formData.get("repoFullName") ?? ""));
  if (!fullName) return;

  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: { githubConnected: true, githubAccessToken: true, githubDefaultRepo: true },
  });
  if (!company?.githubConnected) return;
  const { getCompanyGithubToken } = await import("@/lib/github-token");
  const token = await getCompanyGithubToken(user.companyId);
  if (!token) return;

  // Never store a repository the connected GitHub account cannot see.
  try {
    const repos = await listUserRepos(token);
    const match = repos.find((repo) => repo.fullName.toLowerCase() === fullName.toLowerCase());
    if (!match) return;
  } catch {
    return;
  }

  await addCompanyRepo(user.companyId, fullName);
  const row = await db.repo.findUnique({
    where: { companyId_fullName: { companyId: user.companyId, fullName: fullName } },
    select: { id: true },
  });
  if (row) await setCompanyDefaultRepo(user.companyId, row.id);
  else {
    if (
      company.githubDefaultRepo &&
      company.githubDefaultRepo.toLowerCase() !== fullName.toLowerCase()
    ) {
      const { savePreviewForRepo } = await import("@/lib/preview-config");
      await savePreviewForRepo(user.companyId, company.githubDefaultRepo);
    }
    await db.company.update({
      where: { id: user.companyId },
      data: { githubDefaultRepo: fullName },
    });
    const { resetWorkspaceOutputs } = await import("@/lib/sync");
    const { restorePreviewForRepo } = await import("@/lib/preview-config");
    await resetWorkspaceOutputs(user.companyId);
    await restorePreviewForRepo(user.companyId, fullName);
  }
  await db.notification
    .updateMany({
      where: {
        companyId: user.companyId,
        kind: "integration",
        title: { in: ["Connect GitHub", "Choose a GitHub repository"] },
        readAt: null,
      },
      data: { readAt: new Date() },
    })
    .catch(() => null);
  revalidatePath("/settings");
  revalidatePath("/onboarding");
  revalidatePath("/dashboard");
}

/** Manually trigger one Sync step (legacy endpoint, no longer in the main UI). */
export async function startSyncStep(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/dashboard");
  const kind = String(formData.get("kind") ?? "");
  if (!isSyncKind(kind)) redirect("/dashboard");
  const result = await enqueueSyncStep(user.companyId, kind);
  if (result.error) {
    redirect(`/dashboard?sync=${encodeURIComponent(result.error)}`);
  }
  revalidatePath("/dashboard");
  redirect("/dashboard");
}
