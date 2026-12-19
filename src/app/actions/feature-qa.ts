"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { enqueueFeatureQa } from "@/lib/queue";
import { logEvent } from "@/lib/agents/orchestrator";

/** Click-to-start Playwright QA run against the request's feature demo. */
export async function startFeatureQa(formData: FormData): Promise<void> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!request) redirect("/dashboard");
  if (!can.runVerification(user.role) && !can.manageCompany(user.role) && !can.runPipeline(user.role)) {
    redirect(`/requests/${requestId}/changes/tests`);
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
        status: "queued",
      },
    });
    await enqueueFeatureQa(run.id, requestId);
    await logEvent(
      requestId,
      "qa",
      `Demo QA queued against feature demo v${demo?.version ?? 0}.`
    );
  }
  revalidatePath(`/requests/${requestId}/changes/tests`);
  redirect(`/requests/${requestId}/changes/tests#qa-run`);
}
