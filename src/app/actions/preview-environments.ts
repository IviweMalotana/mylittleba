"use server";

import { redirect } from "next/navigation";
import { safeNext } from "@/lib/safe-next";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { db } from "@/lib/db";
import { getCompanyGithubToken } from "@/lib/github-token";
import {
  cleanupRequestPreviewEnvironments,
  ensureBaselineEnvironment,
  ensureFeatureEnvironment,
} from "@/lib/preview-environments";
import { deleteRailwayPreviewEnvironment } from "@/lib/railway-preview";

function parseFullFiles(raw: string | null | undefined): Array<{ path: string; contents: string }> {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as {
      files?: Array<{ path?: unknown; fullContents?: unknown; hunks?: unknown }>;
    };
    const files = (data.files ?? [])
      .filter((file) => typeof file?.path === "string" && typeof file.fullContents === "string")
      .map((file) => ({ path: file.path as string, contents: file.fullContents as string }));
    if (files.length > 0) return files;
    // Fall back to reconstructing an updated file from its proposed hunk lines
    // when only hunks were stored.
    return (data.files ?? [])
      .filter((file) => typeof file?.path === "string" && Array.isArray(file.hunks))
      .map((file) => {
        const lines = ((file.hunks as Array<{ after?: Array<{ text?: string }> }>) ?? [])
          .flatMap((hunk) => hunk.after ?? [])
          .map((line) => line.text ?? "");
        return { path: file.path as string, contents: lines.join("\n") };
      })
      .filter((file) => file.contents.trim().length > 0);
  } catch {
    return [];
  }
}

/** Rebuild a feature request's preview environment from the stored code proposal. */
export async function retryFeatureEnvironment(formData: FormData): Promise<void> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true, title: true, repoFullName: true },
  });
  if (!request) redirect("/dashboard");
  if (!can.runPipeline(user.role)) redirect(`/requests/${requestId}`);
  await cleanupRequestPreviewEnvironments(user.companyId, requestId).catch(() => null);
  const [company, codeChange] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { githubDefaultRepo: true },
    }),
    db.featureChange.findUnique({
      where: { requestId_kind: { requestId, kind: "code" } },
      select: { dataJson: true },
    }),
  ]);
  const repo = request.repoFullName || company?.githubDefaultRepo || "";
  const token = await getCompanyGithubToken(user.companyId).catch(() => null);
  const files = parseFullFiles(codeChange?.dataJson);
  let baseSha = "";
  try {
    baseSha = (JSON.parse(codeChange?.dataJson || "{}") as { baseSha?: string }).baseSha ?? "";
  } catch {
    baseSha = "";
  }
  if (repo && token && files.length > 0 && baseSha) {
    const env = await ensureFeatureEnvironment({
      companyId: user.companyId,
      requestId,
      repo,
      baseSha,
      githubToken: token,
      files,
      title: request.title,
    }).catch(() => null);
    if (env?.url) {
      const { generateFeatureChanges } = await import("@/lib/feature-changes");
      const { withAiUsage } = await import("@/lib/ai/usage");
      await withAiUsage(
        { companyId: user.companyId, requestId, kind: "feature-changes" },
        () => generateFeatureChanges(user.companyId, requestId, { kinds: ["design", "demo"] })
      ).catch(() => null);
      revalidatePath(`/requests/${requestId}/changes/design`);
    }
  }
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/changes/design`);
  revalidatePath("/design");
  redirect(`/requests/${requestId}`);
}

/** Delete a feature request's preview environment + branch. */
export async function deleteFeatureEnvironment(formData: FormData): Promise<void> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!request) redirect("/dashboard");
  if (!can.runPipeline(user.role) && !can.manageCompany(user.role)) redirect("/dashboard");
  await cleanupRequestPreviewEnvironments(user.companyId, requestId).catch(() => null);
  revalidatePath(`/requests/${requestId}`);
  revalidatePath("/design");
  const nextRaw = String(formData.get("next") ?? `/requests/${requestId}`);
  const next = safeNext(nextRaw, `/requests/${requestId}`);
  redirect(next);
}

/** Retry the baseline preview environment for the last synced commit. */
export async function retryBaselineEnvironment(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) redirect("/design");
  const [company, codeOutput] = await Promise.all([
    db.company.findUnique({ where: { id: user.companyId }, select: { githubDefaultRepo: true } }),
    db.workspaceOutput.findUnique({
      where: { companyId_kind: { companyId: user.companyId, kind: "code" } },
      select: { dataJson: true, sourceSha: true },
    }),
  ]);
  let repo = company?.githubDefaultRepo ?? "";
  let branch = "main";
  let sha = codeOutput?.sourceSha ?? "";
  try {
    const data = JSON.parse(codeOutput?.dataJson || "{}") as {
      repo?: string;
      branch?: string;
      sha?: string;
    };
    repo = data.repo || repo;
    branch = data.branch || branch;
    sha = data.sha || sha;
  } catch {
    /* use stored sourceSha */
  }
  if (!repo || !sha) redirect("/settings#sync");
  const previous = await db.previewEnvironment.findMany({
    where: { companyId: user.companyId, kind: "baseline", status: { in: ["ready", "error", "provisioning"] } },
    select: { id: true, railwayEnvironmentId: true },
  });
  for (const old of previous) {
    if (old.railwayEnvironmentId) {
      await deleteRailwayPreviewEnvironment(user.companyId, old.railwayEnvironmentId).catch(() => null);
    }
  }
  await db.previewEnvironment
    .updateMany({
      where: { id: { in: previous.map((row) => row.id) } },
      data: { status: "deleted", url: "", summary: "Replaced by a baseline retry." },
    })
    .catch(() => null);
  await ensureBaselineEnvironment(user.companyId, { repo, branch, sha }).catch(() => null);
  revalidatePath("/design");
  revalidatePath("/settings");
  const nextRaw = String(formData.get("next") ?? "/design");
  const next = safeNext(nextRaw, "/design");
  redirect(next);
}
