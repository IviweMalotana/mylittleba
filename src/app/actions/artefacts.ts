"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import {
  generateBusinessCase,
  generateChangePack,
  generateUatPack,
  parseBusinessCase,
  parseChangePack,
  parseUatPack,
  type ArtefactSeed,
  type BusinessCaseOption,
  type BusinessCasePayload,
  type ChangePackPayload,
  type UatStatus,
} from "@/lib/artefacts";
import { parseMethodologySelection, resolveMethodology } from "@/lib/methodology/catalog";
import { parseWritingStyle, resolveWritingStyle } from "@/lib/writing-style";
import { withAiUsage } from "@/lib/ai/usage";

/**
 * Business case, UAT pack, change pack and defect log.
 *
 * All reads and writes are company-scoped. Generation follows the pipeline role
 * gate; UAT results additionally accept the QA role. Nothing here changes the
 * request status or writes code — these are preparation artefacts.
 */

export type ArtefactState = { error?: string; saved?: boolean } | undefined;

function parseArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

function parseRules(json: string | null | undefined): number {
  if (!json) return 0;
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.length : 0;
  } catch {
    return 0;
  }
}

async function loadSeed(requestId: string, companyId: string): Promise<ArtefactSeed | null> {
  const request = await db.request.findFirst({
    where: { id: requestId, companyId },
    include: {
      brd: true,
      plan: true,
      productDecision: true,
      stories: { orderBy: { sortOrder: "asc" } },
      company: {
        select: {
          name: true,
          about: true,
          voice: true,
          writingStyleConfig: true,
          methodologyConfig: true,
          modelRouting: true,
        },
      },
    },
  });
  if (!request) return null;

  const methodology = resolveMethodology(
    parseMethodologySelection(request.company.methodologyConfig)
  );
  const writingStyle = resolveWritingStyle(
    parseWritingStyle(request.company.writingStyleConfig)
  );

  return {
    title: request.title,
    description: request.description,
    type: request.type,
    brief: request.discoveryBrief,
    brdNarrative: request.brd?.narrative ?? "",
    gherkin: request.brd?.gherkin ?? "",
    criteria: parseArray(request.brd?.acceptanceCriteria),
    stories: request.stories.map((story) => ({
      key: story.key,
      title: story.title,
      asA: story.asA,
      iWant: story.iWant,
      soThat: story.soThat,
      acceptance: parseArray(story.acceptance),
    })),
    planSummary: request.plan?.summary ?? "",
    planSteps: parseArray(request.plan?.steps),
    productDecision: request.productDecision?.decision ?? null,
    companyName: request.company.name,
    companyAbout: request.company.about,
    companyVoice: request.company.voice,
    writingStyleBlock: writingStyle.promptBlock,
    methodologyBlock: methodology.promptBlock,
    routing: request.company.modelRouting,
  };
}

async function upsertArtefact(input: {
  requestId: string;
  companyId: string;
  kind: string;
  payload: unknown;
  model: string;
}): Promise<boolean> {
  const owned = await db.request.findFirst({
    where: { id: input.requestId, companyId: input.companyId },
    select: { id: true },
  });
  if (!owned) return false;

  await db.requestArtefact.upsert({
    where: { requestId_kind: { requestId: input.requestId, kind: input.kind } },
    create: {
      requestId: input.requestId,
      kind: input.kind,
      payload: JSON.stringify(input.payload),
      model: input.model,
      status: "ready",
    },
    update: {
      payload: JSON.stringify(input.payload),
      model: input.model,
      status: "ready",
      generatedAt: new Date(),
    },
  });
  return true;
}

export async function generateBusinessCaseAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/requests");
  const requestId = String(formData.get("requestId") ?? "");
  const seed = await loadSeed(requestId, user.companyId);
  if (!seed) redirect("/requests");

  const result = await withAiUsage(
    {
      companyId: user.companyId,
      requestId,
      actorId: user.id,
      kind: "business-case",
      role: "ba",
    },
    () => generateBusinessCase(seed)
  );
  await upsertArtefact({
    requestId,
    companyId: user.companyId,
    kind: "business-case",
    payload: result.payload,
    model: result.model,
  });
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/business-case`);
  revalidatePath(`/requests/${requestId}/ba/uat`);
  revalidatePath(`/requests/${requestId}/ba/adoption`);
}

function optionsFromText(value: string, current: BusinessCaseOption[]): BusinessCaseOption[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, cost, benefit, risk, recommended] = line.split("|").map((part) => part.trim());
      const previous = current.find(
        (option) => option.name.toLowerCase() === (name ?? "").toLowerCase()
      );
      return {
        name: name ?? "",
        description: previous?.description ?? "",
        cost: cost ?? "",
        benefit: benefit ?? "",
        risk: risk ?? "",
        recommended: (recommended ?? "").toLowerCase() === "yes",
      };
    })
    .filter((option) => option.name);
}

function lines(value: FormDataEntryValue | null): string[] {
  return String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 20);
}

export async function saveBusinessCaseAction(
  _prev: ArtefactState,
  formData: FormData
): Promise<ArtefactState> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) return { error: "Your role cannot edit the business case." };
  const requestId = String(formData.get("requestId") ?? "");

  const existing = await db.requestArtefact.findFirst({
    where: {
      requestId,
      kind: "business-case",
      request: { companyId: user.companyId },
    },
  });
  if (!existing) return { error: "Generate the business case first." };

  const current = parseBusinessCase(existing.payload);
  if (!current) return { error: "The stored business case could not be read." };

  const options = optionsFromText(
    String(formData.get("options") ?? ""),
    current.options
  );
  const next: BusinessCasePayload = {
    problem: String(formData.get("problem") ?? "").trim().slice(0, 6000),
    options: options.length > 0 ? options : current.options,
    recommendation: String(formData.get("recommendation") ?? "").trim().slice(0, 4000),
    benefits: lines(formData.get("benefits")),
    risks: lines(formData.get("risks")),
    successMeasures: lines(formData.get("successMeasures")),
    assumptions: lines(formData.get("assumptions")),
  };
  if (!next.problem || !next.recommendation) {
    return { error: "The problem and recommendation cannot be empty." };
  }

  await db.requestArtefact.update({
    where: { id: existing.id },
    data: { payload: JSON.stringify(next), status: "ready" },
  });
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/business-case`);
  revalidatePath(`/requests/${requestId}/ba/uat`);
  revalidatePath(`/requests/${requestId}/ba/adoption`);
  return { saved: true };
}

export async function generateUatPackAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/requests");
  const requestId = String(formData.get("requestId") ?? "");
  const seed = await loadSeed(requestId, user.companyId);
  if (!seed) redirect("/requests");

  const result = await withAiUsage(
    {
      companyId: user.companyId,
      requestId,
      actorId: user.id,
      kind: "uat-pack",
      role: "qa",
    },
    () => generateUatPack(seed)
  );

  // Regenerating must not wipe recorded results: carry them across when the
  // criterion text still matches.
  const existing = await db.requestArtefact.findFirst({
    where: { requestId, kind: "uat-pack", request: { companyId: user.companyId } },
  });
  const previous = parseUatPack(existing?.payload);
  if (previous) {
    const byCriterion = new Map(
      previous.scenarios.map((scenario) => [scenario.criterion.trim().toLowerCase(), scenario])
    );
    result.payload.scenarios = result.payload.scenarios.map((scenario) => {
      const match = byCriterion.get(scenario.criterion.trim().toLowerCase());
      return match
        ? {
            ...scenario,
            status: match.status,
            notes: match.notes,
            testedBy: match.testedBy,
            testedAt: match.testedAt,
          }
        : scenario;
    });
  }

  await upsertArtefact({
    requestId,
    companyId: user.companyId,
    kind: "uat-pack",
    payload: result.payload,
    model: result.model,
  });
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/business-case`);
  revalidatePath(`/requests/${requestId}/ba/uat`);
  revalidatePath(`/requests/${requestId}/ba/adoption`);
}

const uatStatuses = ["pending", "passed", "failed", "blocked"] as const;

export async function saveUatScenarioAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role) && !can.runVerification(user.role)) {
    redirect("/requests");
  }
  const requestId = String(formData.get("requestId") ?? "");
  const scenarioId = String(formData.get("scenarioId") ?? "");
  const rawStatus = String(formData.get("status") ?? "pending");
  const status = (uatStatuses as readonly string[]).includes(rawStatus)
    ? (rawStatus as UatStatus)
    : "pending";

  const artefact = await db.requestArtefact.findFirst({
    where: {
      requestId,
      kind: "uat-pack",
      request: { companyId: user.companyId },
    },
  });
  if (!artefact) redirect(`/requests/${requestId}`);
  const payload = parseUatPack(artefact.payload);
  if (!payload) redirect(`/requests/${requestId}`);

  const scenarios = payload.scenarios.map((scenario) =>
    scenario.id === scenarioId
      ? {
          ...scenario,
          status,
          notes: String(formData.get("notes") ?? "").trim().slice(0, 2000),
          testedBy: user.name ?? user.email,
          testedAt: new Date().toISOString(),
        }
      : scenario
  );
  const updated = { ...payload, scenarios };
  await db.requestArtefact.update({
    where: { id: artefact.id },
    data: {
      payload: JSON.stringify(updated),
      status: scenarios.every((scenario) => scenario.status === "passed")
        ? "ready"
        : "draft",
    },
  });
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/business-case`);
  revalidatePath(`/requests/${requestId}/ba/uat`);
  revalidatePath(`/requests/${requestId}/ba/adoption`);
}

const severities = ["low", "medium", "high", "critical"] as const;
const defectStatuses = ["open", "in_progress", "fixed", "verified", "closed"] as const;

export async function addDefectAction(
  _prev: ArtefactState,
  formData: FormData
): Promise<ArtefactState> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) return { error: "Your role cannot log defects." };
  const requestId = String(formData.get("requestId") ?? "");

  const parsed = z
    .object({
      title: z.string().trim().min(3, "Give the defect a title").max(200),
      severity: z.enum(severities),
      steps: z.string().trim().max(4000).optional(),
      expected: z.string().trim().max(2000).optional(),
      actual: z.string().trim().max(2000).optional(),
      ownerName: z.string().trim().max(120).optional(),
    })
    .safeParse({
      title: formData.get("title"),
      severity: formData.get("severity") ?? "medium",
      steps: formData.get("steps") ?? "",
      expected: formData.get("expected") ?? "",
      actual: formData.get("actual") ?? "",
      ownerName: formData.get("ownerName") ?? "",
    });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid defect" };

  const owned = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!owned) return { error: "Request not found." };

  await db.defect.create({
    data: {
      requestId,
      title: parsed.data.title,
      severity: parsed.data.severity,
      steps: parsed.data.steps ?? "",
      expected: parsed.data.expected ?? "",
      actual: parsed.data.actual ?? "",
      ownerName: parsed.data.ownerName || null,
      createdById: user.id,
    },
  });
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/business-case`);
  revalidatePath(`/requests/${requestId}/ba/uat`);
  revalidatePath(`/requests/${requestId}/ba/adoption`);
  return { saved: true };
}

export async function updateDefectAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/requests");
  const requestId = String(formData.get("requestId") ?? "");
  const defectId = String(formData.get("defectId") ?? "");
  const raw = String(formData.get("status") ?? "");
  const status = (defectStatuses as readonly string[]).includes(raw) ? raw : "open";

  const defect = await db.defect.findFirst({
    where: { id: defectId, request: { companyId: user.companyId } },
  });
  if (!defect) redirect(`/requests/${requestId}`);

  await db.defect.update({
    where: { id: defect.id },
    data: {
      status,
      resolvedAt:
        status === "verified" || status === "closed"
          ? (defect.resolvedAt ?? new Date())
          : null,
    },
  });
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/business-case`);
  revalidatePath(`/requests/${requestId}/ba/uat`);
  revalidatePath(`/requests/${requestId}/ba/adoption`);
}

export async function generateChangePackAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/requests");
  const requestId = String(formData.get("requestId") ?? "");
  const seed = await loadSeed(requestId, user.companyId);
  if (!seed) redirect("/requests");

  const result = await withAiUsage(
    {
      companyId: user.companyId,
      requestId,
      actorId: user.id,
      kind: "change-pack",
      role: "docs",
    },
    () => generateChangePack(seed)
  );
  await upsertArtefact({
    requestId,
    companyId: user.companyId,
    kind: "change-pack",
    payload: result.payload,
    model: result.model,
  });
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/business-case`);
  revalidatePath(`/requests/${requestId}/ba/uat`);
  revalidatePath(`/requests/${requestId}/ba/adoption`);
}

export async function saveChangePackAction(
  _prev: ArtefactState,
  formData: FormData
): Promise<ArtefactState> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) return { error: "Your role cannot edit the change pack." };
  const requestId = String(formData.get("requestId") ?? "");

  const existing = await db.requestArtefact.findFirst({
    where: {
      requestId,
      kind: "change-pack",
      request: { companyId: user.companyId },
    },
  });
  if (!existing) return { error: "Generate the change pack first." };
  const current = parseChangePack(existing.payload);
  if (!current) return { error: "The stored change pack could not be read." };

  const faq = String(formData.get("faq") ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [question, answer] = line.split("|");
      return {
        question: (question ?? "").trim(),
        answer: (answer ?? "").trim(),
      };
    })
    .filter((item) => item.question)
    .slice(0, 20);

  const next: ChangePackPayload = {
    audience: String(formData.get("audience") ?? "").trim().slice(0, 500),
    userGuide: String(formData.get("userGuide") ?? "").trim().slice(0, 16000),
    trainingOutline: String(formData.get("trainingOutline") ?? "").trim().slice(0, 16000),
    commsEmail: String(formData.get("commsEmail") ?? "").trim().slice(0, 12000),
    faq: faq.length > 0 ? faq : current.faq,
  };
  if (!next.userGuide || !next.trainingOutline || !next.commsEmail) {
    return { error: "User guide, training outline and comms email cannot be empty." };
  }

  await db.requestArtefact.update({
    where: { id: existing.id },
    data: { payload: JSON.stringify(next), status: "ready" },
  });
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/ba/business-case`);
  revalidatePath(`/requests/${requestId}/ba/uat`);
  revalidatePath(`/requests/${requestId}/ba/adoption`);
  return { saved: true };
}
