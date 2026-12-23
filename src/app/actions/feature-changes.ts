"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { generateFeatureChanges } from "@/lib/feature-changes";
import { withAiUsage } from "@/lib/ai/usage";

/**
 * Recompute the request's affected-change outputs and issue a new feature demo
 * version. Never touches the repository; only reads baseline Sync snapshots.
 */
export async function regenerateFeatureChanges(formData: FormData): Promise<void> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  if (!requestId) redirect("/requests");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!request) redirect("/requests");
  if (!can.runPipeline(user.role)) {
    redirect(`/requests/${requestId}`);
  }
  try {
    await withAiUsage({ companyId: user.companyId, requestId, kind: "feature-changes" }, () =>
      generateFeatureChanges(user.companyId, requestId)
    );
  } catch (err) {
    console.warn(`[feature-changes] regenerate failed: ${(err as Error).message}`);
  }
  revalidatePath(`/requests/${requestId}`);
  const kind = String(formData.get("kind") ?? "");
  if (kind) {
    revalidatePath(`/requests/${requestId}/changes/${kind}`);
    redirect(`/requests/${requestId}/changes/${kind}`);
  }
  redirect(`/requests/${requestId}`);
}
