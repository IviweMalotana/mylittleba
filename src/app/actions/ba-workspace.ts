"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { withAiUsage } from "@/lib/ai/usage";
import { loadBaSeed } from "@/lib/ba-seed";
import {
  BA_PLAN_KIND,
  generateBaWorkspace,
  parseBaWorkspace,
  type BaWorkspacePayload,
} from "@/lib/ba-workspace";

async function loadPlan(requestId: string, companyId: string) {
  const row = await db.requestArtefact.findFirst({
    where: { requestId, kind: BA_PLAN_KIND, request: { companyId } },
  });
  if (!row) return null;
  const payload = parseBaWorkspace(row.payload);
  return payload ? { row, payload } : null;
}

async function savePlan(requestId: string, companyId: string, payload: BaWorkspacePayload, model: string) {
  const owned = await db.request.findFirst({
    where: { id: requestId, companyId },
    select: { id: true },
  });
  if (!owned) return false;
  await db.requestArtefact.upsert({
    where: { requestId_kind: { requestId, kind: BA_PLAN_KIND } },
    create: {
      requestId,
      kind: BA_PLAN_KIND,
      payload: JSON.stringify(payload),
      model,
      status: "ready",
    },
    update: { payload: JSON.stringify(payload), model, status: "ready", generatedAt: new Date() },
  });
  return true;
}

export async function generateBaWorkspaceAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/requests");
  const requestId = String(formData.get("requestId") ?? "");
  const seed = await loadBaSeed(requestId, user.companyId);
  if (!seed) redirect("/requests");
  const result = await withAiUsage(
    { companyId: user.companyId, requestId, actorId: user.id, kind: "ba-plan", role: "ba" },
    () => generateBaWorkspace(seed)
  );
  await savePlan(requestId, user.companyId, result.payload, result.model);
  const allowed = ["business-case", "measurement", "compliance", "adoption", "systems", "uat"];
  const rawKind = String(formData.get("returnKind") ?? "measurement");
  const kind = allowed.includes(rawKind) ? rawKind : "measurement";
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/${kind}`);
  redirect(`/requests/${requestId}/ba/${kind}`);
}

export async function updateBaItemAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/requests");
  const requestId = String(formData.get("requestId") ?? "");
  const section = String(formData.get("section") ?? "");
  const index = Number(formData.get("index") ?? -1);
  const plan = await loadPlan(requestId, user.companyId);
  if (!plan || !Number.isInteger(index) || index < 0) {
    redirect(`/requests/${requestId}/ba`);
  }
  const next = structuredClone(plan.payload) as BaWorkspacePayload;
  const value = (key: string) => String(formData.get(key) ?? "").trim().slice(0, 800);

  if (section === "measurement" && next.measurement[index]) {
    next.measurement[index] = {
      ...next.measurement[index],
      current: value("current"),
      status: value("status") || next.measurement[index].status,
      owner: value("owner") || next.measurement[index].owner,
    };
  } else if (section === "compliance" && next.compliance[index]) {
    next.compliance[index] = {
      ...next.compliance[index],
      status: value("status") || next.compliance[index].status,
      owner: value("owner") || next.compliance[index].owner,
      evidence: value("evidence"),
      notes: value("notes"),
    };
  } else if (section === "adoption" && next.adoption[index]) {
    next.adoption[index] = {
      ...next.adoption[index],
      status: value("status") || next.adoption[index].status,
      owner: value("owner") || next.adoption[index].owner,
      channel: value("channel") || next.adoption[index].channel,
    };
  } else if (section === "systems" && next.systems[index]) {
    next.systems[index] = {
      ...next.systems[index],
      status: value("status") || next.systems[index].status,
      owner: value("owner") || next.systems[index].owner,
      role: value("role") || next.systems[index].role,
      failureImpact: value("failureImpact") || next.systems[index].failureImpact,
    };
  }

  await savePlan(requestId, user.companyId, next, plan.row.model || "manual");
  const kind = ["measurement", "compliance", "adoption", "systems"].includes(section)
    ? section
    : "measurement";
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/${kind}`);
  redirect(`/requests/${requestId}/ba/${kind}`);
}

export async function savePrioritisationAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/requests");
  const requestId = String(formData.get("requestId") ?? "");
  const owned = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!owned) redirect("/requests");

  const allowed = ["NOW", "NEXT", "LATER", "NO"];
  const rawDecision = String(formData.get("decision") ?? "REVIEW").toUpperCase();
  const decision = allowed.includes(rawDecision) ? rawDecision : "REVIEW";
  const score = (key: string) => {
    const n = Number(formData.get(key) ?? 3);
    return Number.isFinite(n) ? Math.min(5, Math.max(1, Math.round(n))) : 3;
  };
  const value = score("value");
  const risk = score("risk");
  const confidence = score("confidence");
  const rationale = String(formData.get("rationale") ?? "").trim().slice(0, 3000);
  const dependencies = String(formData.get("dependencies") ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12);

  await db.productDecision.upsert({
    where: { requestId },
    create: {
      requestId,
      decision,
      rationale,
      value,
      risk,
      confidence,
      dependencies: JSON.stringify(dependencies),
      model: "manual",
      validatedById: user.id,
      validatedAt: new Date(),
    },
    update: {
      decision,
      rationale,
      value,
      risk,
      confidence,
      dependencies: JSON.stringify(dependencies),
      model: "manual",
      validatedById: user.id,
      validatedAt: new Date(),
    },
  });
  revalidatePath("/priorities");
  revalidatePath(`/requests/${requestId}`);
  revalidatePath("/delivery");
  redirect("/priorities");
}
