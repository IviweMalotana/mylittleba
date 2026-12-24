"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { enqueueFeatureQa } from "@/lib/queue";
import { logEvent } from "@/lib/agents/orchestrator";
import { isImplementationReady } from "@/lib/implementation-policy";

/**
 * Click-to-start Playwright UX tests against the implemented feature preview.
 * Locked until the current code proposal has been implemented (pushed + PR).
 */
export async function startFeatureQa(formData: FormData): Promise<void> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!request) redirect("/dashboard");
  const back = `/requests/${requestId}/changes/tests`;
  if (!can.runVerification(user.role) && !can.manageCompany(user.role) && !can.runPipeline(user.role)) {
    redirect(`${back}?testsError=${encodeURIComponent("Your role cannot run tests.")}#qa-run`);
  }

  const [codeChange, implementation] = await Promise.all([
    db.featureChange.findUnique({
      where: { requestId_kind: { requestId, kind: "code" } },
      select: { version: true },
    }),
    db.demoBuild.findFirst({
      where: { requestId, companyId: user.companyId },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, prNumber: true, codeVersion: true, prUrl: true, previewUrl: true, branch: true },
    }),
  ]);
  if (!isImplementationReady(implementation, codeChange?.version ?? 0)) {
    redirect(
      `${back}?testsError=${encodeURIComponent(
        "Tests are locked until you press Implement on the Code proposal and the code is pushed to a PR."
      )}#qa-run`
    );
  }

  const active = await db.featureQaRun.findFirst({
    where: { requestId, status: { in: ["queued", "running"] } },
    select: { id: true },
  });
  if (!active) {
    const demo = await db.featureDemo.findFirst({
      where: { requestId, companyId: user.companyId },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const run = await db.featureQaRun.create({
      data: {
        companyId: user.companyId,
        requestId,
        demoVersion: demo?.version ?? 0,
        target: "implementation",
        implementationBuildId: implementation!.id,
        status: "queued",
      },
    });
    await enqueueFeatureQa(run.id, requestId);
    await logEvent(
      requestId,
      "qa",
      `Implementation UX tests queued against PR #${implementation!.prNumber ?? "?"}${implementation!.previewUrl ? ` (${implementation!.previewUrl})` : ""}.`
    );
  }
  revalidatePath(back);
  redirect(`${back}?tests=queued#qa-run`);
}
