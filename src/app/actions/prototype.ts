"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { buildContext } from "@/lib/agents/orchestrator";
import { runPrototype } from "@/lib/agents/prototype";

function parseArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

/** Re-run the prototype agent with the compact prompt (useful after a fallback). */
export async function regeneratePrototype(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/requests");

  const requestId = String(formData.get("requestId") ?? "");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    include: { brd: true, plan: true },
  });
  if (!request || !request.brd || !request.plan) {
    redirect(`/requests/${requestId}`);
  }

  const ctx = await buildContext(request);
  await runPrototype(
    ctx,
    {
      summary: request.plan.summary,
      steps: parseArray(request.plan.steps),
      files: parseArray(request.plan.files),
    },
    {
      narrative: request.brd.narrative,
      gherkin: request.brd.gherkin,
      acceptanceCriteria: parseArray(request.brd.acceptanceCriteria),
      devOpsNotes: parseArray(request.brd.devOpsNotes),
      model: request.brd.model,
    }
  );

  revalidatePath(`/requests/${requestId}`);
  redirect(`/requests/${requestId}`);
}
