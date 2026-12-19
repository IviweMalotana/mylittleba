"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { enqueueDemoBuild } from "@/lib/queue";
import { logEvent } from "@/lib/agents/orchestrator";

/** Click-to-start: build the proposed change on a branch and open a PR. */
export async function startDemoBuild(formData: FormData): Promise<void> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!request) redirect("/dashboard");
  if (!can.runPipeline(user.role) && !can.manageCompany(user.role)) {
    redirect(`/requests/${requestId}/changes/design`);
  }
  const active = await db.demoBuild.findFirst({
    where: { requestId, status: { in: ["queued", "running"] } },
    select: { id: true },
  });
  if (!active) {
    const build = await db.demoBuild.create({
      data: { companyId: user.companyId, requestId, status: "queued" },
    });
    await enqueueDemoBuild(build.id, requestId);
    await logEvent(requestId, "demo_build", "Demo branch build queued (branch + PR).");
  }
  revalidatePath(`/requests/${requestId}/changes/design`);
  redirect(`/requests/${requestId}/changes/design#demo-build`);
}
