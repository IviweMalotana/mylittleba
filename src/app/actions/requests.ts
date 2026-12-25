"use server";

import { redirect } from "next/navigation";
import { safeNext as resolveSafeNext } from "@/lib/safe-next";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { logEvent } from "@/lib/agents/orchestrator";
import { enqueue } from "@/lib/queue";
import { listCompanyRepos } from "@/lib/repos";
import { deletionBlockMessage } from "@/lib/company-deletion";
import { startProposal } from "@/lib/proposal";
import { beginDiscovery } from "@/lib/discovery-service";
import { classifyIntake } from "@/lib/intake";

const createSchema = z.object({
  title: z.string().min(4, "Give the request a clear title"),
  description: z.string().min(10, "Add a bit more detail so the agent can work"),
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  repoFullName: z.string().optional(),
  projectId: z.string().optional(),
  jiraIssueKey: z.string().optional(),
  designPrototypeUrl: z.string().url().optional().or(z.literal("")),
});

const JIRA_ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

export type ReqActionState = { error?: string } | undefined;

/**
 * File a new request, then kick off phase 1 of the pipeline (UX check → BRD).
 * The pipeline runs inline before redirect; for production you'd move this to a
 * background job/queue.
 */
export async function createRequest(
  _prev: ReqActionState,
  formData: FormData
): Promise<ReqActionState> {
  const user = await requireUser();
  const deletionBlock = await deletionBlockMessage(user.companyId);
  if (deletionBlock) return { error: deletionBlock };
  const { syncBlockMessage } = await import("@/lib/sync");
  const syncBlock = await syncBlockMessage(user.companyId);
  if (syncBlock) return { error: syncBlock };
  const parsed = createSchema.safeParse({
    title: formData.get("title"),
    description: formData.get("description"),
    priority: formData.get("priority") ?? "normal",
    repoFullName: formData.get("repoFullName") ?? undefined,
    projectId: formData.get("projectId") ?? undefined,
    jiraIssueKey: formData.get("jiraIssueKey") ?? undefined,
    designPrototypeUrl: formData.get("designPrototypeUrl") ?? undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  const intake = classifyIntake(parsed.data.description);
  if (intake.kind !== "change") return { error: intake.message };

  // Only accept a repo that's actually connected to this company; else leave
  // null so the pipeline falls back to the company default.
  let repoFullName: string | null = null;
  if (parsed.data.repoFullName) {
    const repos = await listCompanyRepos(user.companyId);
    if (repos.some((r) => r.fullName === parsed.data.repoFullName)) {
      repoFullName = parsed.data.repoFullName;
    }
  }

  // A project must belong to this company; an unknown id is rejected rather
  // than silently dropped, so the delivery-ticket stage always has a target.
  let projectId: string | null = null;
  const rawProjectId = (parsed.data.projectId ?? "").trim();
  if (rawProjectId) {
    const project = await db.project.findFirst({
      where: { id: rawProjectId, companyId: user.companyId },
      select: { id: true },
    });
    if (!project) {
      return { error: "That project does not belong to this workspace." };
    }
    projectId = project.id;
  }

  // Jira keys are user-entered; normalize and sanity-check before they reach
  // the delivery-ticket stage (which treats the key as the parent epic).
  const jiraIssueKey = (parsed.data.jiraIssueKey ?? "").trim().toUpperCase() || null;
  if (jiraIssueKey && !JIRA_ISSUE_KEY.test(jiraIssueKey)) {
    return { error: "Jira issue key must look like ABC-123." };
  }

  const request = await db.request.create({
    data: {
      title: parsed.data.title,
      description: parsed.data.description,
      priority: parsed.data.priority,
      repoFullName,
      projectId,
      jiraIssueKey,
      designPrototypeUrl: parsed.data.designPrototypeUrl || null,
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
  redirect(`/requests/${request.id}`);
}

/** Retry a failed proposal run from the simplified request page. */
export async function retryProposal(formData: FormData): Promise<void> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!request) redirect("/dashboard");
  if (!can.runPipeline(user.role)) redirect(`/requests/${requestId}`);
  await logEvent(requestId, "changes", "Proposal generation retried.");
  try {
    const { cleanupRequestPreviewEnvironments } = await import("@/lib/preview-environments");
    await cleanupRequestPreviewEnvironments(user.companyId, requestId);
  } catch {
    /* preview cleanup is best effort */
  }
  await startProposal(requestId, { force: true });
  revalidatePath(`/requests/${requestId}`);
  redirect(`/requests/${requestId}`);
}

/** Update the request with a follow-up change and regenerate every output. */
export async function reviseRequestProposal(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/dashboard");
  if (await deletionBlockMessage(user.companyId)) redirect("/settings");
  const requestId = String(formData.get("requestId") ?? "");
  const changeText = String(formData.get("change") ?? "").replace(/\s+/g, " ").trim();
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true, description: true },
  });
  if (!request) redirect("/dashboard");
  const intake = classifyIntake(changeText);
  if (intake.kind !== "change") {
    redirect(`/requests/${requestId}?reviseError=${encodeURIComponent(intake.message)}`);
  }
  await db.request.update({
    where: { id: requestId },
    data: {
      description: `${request.description.trim()}\n\nFollow-up change: ${changeText}`.slice(0, 16000),
      status: "DISCOVERY",
      discoveryState: "confirmed",
      teamValidatedAt: null,
    },
  });
  try {
    const { cleanupRequestPreviewEnvironments } = await import("@/lib/preview-environments");
    await cleanupRequestPreviewEnvironments(user.companyId, requestId);
  } catch {
    /* preview cleanup is best effort */
  }
  await db.$transaction([
    db.plan.deleteMany({ where: { requestId } }),
    db.story.deleteMany({ where: { requestId } }),
    db.diagram.deleteMany({ where: { requestId } }),
    db.featureChange.deleteMany({ where: { requestId } }),
    db.featureDemo.deleteMany({ where: { requestId } }),
    db.featureQaRun.deleteMany({ where: { requestId } }),
    db.demoBuild.deleteMany({ where: { requestId } }),
    db.deliveryTask.deleteMany({ where: { requestId } }),
    db.productDecision.deleteMany({ where: { requestId } }),
    db.approval.deleteMany({ where: { requestId } }),
  ]);
  await logEvent(requestId, "changes", `Follow-up change added: ${changeText}`);
  await startProposal(requestId, { force: true });
  revalidatePath(`/requests/${requestId}`);
  revalidatePath("/dashboard");
  redirect(`/requests/${requestId}`);
}

/** Human decision on the drafted BRD. */
export async function decideBrd(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (await deletionBlockMessage(user.companyId)) redirect("/settings");
  const requestId = String(formData.get("requestId"));
  const decision = String(formData.get("decision")) as
    | "ACCEPTED"
    | "REJECTED"
    | "ALTERED";
  const note = (formData.get("note") as string | null)?.trim() || null;

  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    include: { brd: true },
  });
  if (!request) redirect("/requests");
  if (request.status !== "AWAITING_APPROVAL") {
    // Nothing to decide; avoid double-runs.
    redirect(`/requests/${requestId}`);
  }

  // If the reviewer altered the BRD, persist their edits first.
  if (decision === "ALTERED" && request.brd) {
    const narrative = (formData.get("narrative") as string | null)?.trim();
    const gherkin = (formData.get("gherkin") as string | null)?.trim();
    if (narrative || gherkin) {
      await db.brd.update({
        where: { requestId },
        data: {
          narrative: narrative || request.brd.narrative,
          gherkin: gherkin || request.brd.gherkin,
          version: { increment: 1 },
        },
      });
    }
  }

  await db.approval.create({
    data: { requestId, userId: user.id, decision, note },
  });
  await logEvent(
    requestId,
    "approval",
    `${user.name ?? user.email} ${decision.toLowerCase()} the BRD.`,
    note ? { note } : undefined
  );

  if (decision === "REJECTED") {
    await db.request.update({ where: { id: requestId }, data: { status: "REJECTED" } });
    revalidatePath(`/requests/${requestId}`);
    redirect(`/requests/${requestId}`);
  }

  // Accepted or altered → run phase 2 (plan → build → test → PR) in the
  // background.
  await enqueue("after_approval", requestId);
  revalidatePath(`/requests/${requestId}`);
  redirect(`/requests/${requestId}`);
}

/**
 * Human decision on the proposed change bundle produced by the Workspace chat.
 * The BA either accepts it as ready for development or rejects it with a note.
 * No code is written or pushed either way — this only moves the request to the
 * final preparation state or stops it.
 */
export async function decideProposal(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (await deletionBlockMessage(user.companyId)) redirect("/settings");
  if (!can.runPipeline(user.role)) redirect("/dashboard");
  const requestId = String(formData.get("requestId") ?? "");
  const rawDecision = String(formData.get("decision") ?? "").toUpperCase();
  const decision = rawDecision === "ACCEPTED" || rawDecision === "REJECTED" ? rawDecision : null;
  if (!requestId || !decision) redirect("/dashboard");
  const note = (formData.get("note") as string | null)?.trim() || null;

  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true, status: true, title: true },
  });
  if (!request) redirect("/dashboard");
  if (request.status !== "AWAITING_TEAM_VALIDATION") {
    redirect(`/requests/${requestId}`);
  }

  await db.approval.create({
    data: { requestId, userId: user.id, decision, note },
  });
  await db.request.update({
    where: { id: requestId },
    data:
      decision === "ACCEPTED"
        ? { status: "READY_FOR_DEV", teamValidatedAt: new Date() }
        : { status: "REJECTED" },
  });
  await logEvent(
    requestId,
    "approval",
    decision === "ACCEPTED"
      ? `${user.name ?? user.email} approved the proposed changes and marked the request ready for development.`
      : `${user.name ?? user.email} rejected the proposed changes.`,
    note ? { note } : undefined
  );
  if (decision === "REJECTED") {
    try {
      const { cleanupRequestPreviewEnvironments } = await import("@/lib/preview-environments");
      await cleanupRequestPreviewEnvironments(user.companyId, requestId);
    } catch {
      /* preview cleanup is best effort */
    }
  }
  revalidatePath(`/requests/${requestId}`);
  revalidatePath("/dashboard");
  redirect(`/requests/${requestId}`);
}

/** Re-run the whole pipeline from scratch (e.g. after a FAILED stage). */
export async function retryRequest(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/requests");
  if (await deletionBlockMessage(user.companyId)) redirect("/settings");
  const requestId = String(formData.get("requestId"));
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
  });
  if (!request) redirect("/requests");

  // A request whose brief was never confirmed goes back to discovery, not
  // straight into a BRD written from an unconfirmed description.
  if (request.discoveryState !== "confirmed") {
    await db.request.update({
      where: { id: requestId },
      data: { status: "DISCOVERY" },
    });
    await logEvent(requestId, "pipeline", "Pipeline restarted: discovery is still open.");
    revalidatePath(`/requests/${requestId}`);
    redirect(`/requests/${requestId}`);
  }

  await logEvent(requestId, "pipeline", "Pipeline restarted from intake.");
  await enqueue("to_approval", requestId);
  revalidatePath(`/requests/${requestId}`);
  redirect(`/requests/${requestId}`);
}

/** Delete a request and its generated outputs. Scoped to the active workspace. */
export async function deleteRequest(formData: FormData): Promise<void> {
  const user = await requireUser();
  const requestId = String(formData.get("requestId") ?? "");
  if (!requestId) redirect("/dashboard");
  if (!can.runPipeline(user.role) && !can.manageCompany(user.role)) {
    redirect("/dashboard");
  }
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true, title: true },
  });
  if (!request) redirect("/dashboard");

  try {
    const { cleanupRequestPreviewEnvironments } = await import("@/lib/preview-environments");
    await cleanupRequestPreviewEnvironments(user.companyId, requestId);
  } catch {
    /* preview cleanup is best effort */
  }

  // Stop any queued proposal/sync work aimed at this request before removing
  // it; Jobs have no FK to Request, so clear them explicitly.
  await db.job
    .updateMany({
      where: {
        requestId,
        status: { in: ["queued", "running"] },
      },
      data: { status: "error", error: "Request deleted", nextAttemptAt: null },
    })
    .catch(() => null);
  await db.job.deleteMany({ where: { requestId } }).catch(() => null);
  await db.request.delete({ where: { id: request.id } });

  revalidatePath("/dashboard");
  revalidatePath("/requests");
  revalidatePath("/", "layout");
  const nextRaw = String(formData.get("next") ?? "/dashboard");
  const target = resolveSafeNext(nextRaw, "/dashboard");
  redirect(target.startsWith(`/requests/${requestId}`) ? "/dashboard" : target);
}
