"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { AGENT_ROLES, type AgentRole } from "@/lib/domain";
import { enqueuePrompt } from "@/lib/queue";
import { logEvent } from "@/lib/agents/orchestrator";

function agentKeyForRole(role: string): string {
  if (role === "ba") return "requirements";
  if (role === "product") return "stories";
  if (role === "ux") return "ux";
  if (role === "backend") return "technical";
  if (role === "qa") return "testing";
  if (role === "release") return "release";
  return "requirements";
}

/** Every agent selection is a prompt: store it, queue it, show the result. */
export async function runAgentPrompt(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/dashboard");
  const { syncBlockMessage } = await import("@/lib/sync");
  if (await syncBlockMessage(user.companyId)) redirect("/dashboard?sync=required");

  const rawRole = String(formData.get("role") ?? "");
  const role = AGENT_ROLES.find((candidate) => candidate === rawRole) as
    | AgentRole
    | undefined;
  const prompt = String(formData.get("prompt") ?? "").trim().slice(0, 4000);
  const requestId = String(formData.get("requestId") ?? "") || null;

  if (!role || !prompt) redirect(`/dashboard`);

  let scopedRequestId: string | null = null;
  if (requestId) {
    const request = await db.request.findFirst({
      where: { id: requestId, companyId: user.companyId },
      select: { id: true },
    });
    scopedRequestId = request?.id ?? null;
  }

  const run = await db.promptRun.create({
    data: {
      companyId: user.companyId,
      requestId: scopedRequestId,
      role,
      prompt,
      status: "queued",
      createdById: user.id,
    },
  });

  await enqueuePrompt(run.id, scopedRequestId ?? "");
  if (scopedRequestId) {
    await logEvent(scopedRequestId, "prompt", `Prompt queued for the ${role} agent: "${prompt.slice(0, 120)}".`, {
      runId: run.id,
      role,
    });
  }

  revalidatePath("/dashboard");
  redirect(`/dashboard?agent=${agentKeyForRole(role)}`);
}
