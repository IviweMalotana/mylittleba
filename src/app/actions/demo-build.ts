"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { enqueueDemoBuild } from "@/lib/queue";
import { logEvent } from "@/lib/agents/orchestrator";
import { parseProposalFiles } from "@/lib/implementation-policy";

/**
 * Click-to-start implementation: push the current code proposal (its complete
 * proposed files) to a separate branch and open a PR for review. It never
 * merges or pushes to the default branch.
 */
export async function startDemoBuild(formData: FormData): Promise<void> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!request) redirect("/dashboard");
  const back = `/requests/${requestId}/changes/code`;
  if (!can.runPipeline(user.role) && !can.manageCompany(user.role)) {
    redirect(`${back}?implementError=${encodeURIComponent("Your role cannot implement code proposals.")}#implementation`);
  }

  const codeChange = await db.featureChange.findUnique({
    where: { requestId_kind: { requestId, kind: "code" } },
    select: { dataJson: true, version: true },
  });
  if (!codeChange) {
    redirect(`${back}?implementError=${encodeURIComponent("Generate the code proposal before implementing it.")}#implementation`);
  }
  const parsed = parseProposalFiles(codeChange.dataJson);
  if (parsed.invalidPaths.length > 0 || parsed.missingFullContents.length > 0 || parsed.files.length === 0) {
    redirect(
      `${back}?implementError=${encodeURIComponent(
        "The code proposal needs complete file contents for every file before it can be pushed. Regenerate the proposal first."
      )}#implementation`
    );
  }

  const active = await db.demoBuild.findFirst({
    where: { requestId, status: { in: ["queued", "running"] } },
    select: { id: true },
  });
  if (!active) {
    const build = await db.demoBuild.create({
      data: {
        companyId: user.companyId,
        requestId,
        status: "queued",
        codeVersion: codeChange.version,
        summary: `Queued code proposal v${codeChange.version} for push + PR.`,
      },
    });
    await enqueueDemoBuild(build.id, requestId);
    await logEvent(
      requestId,
      "implementation",
      `Implementation queued: pushing code proposal v${codeChange.version} to a branch and opening a PR.`
    );
  }
  revalidatePath(back);
  revalidatePath(`/requests/${requestId}/changes/tests`);
  redirect(`${back}?implement=queued#implementation`);
}
