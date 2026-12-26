"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import {
  askNextProcessQuestion,
  generateProcessBlueprint,
  type ProcessCaptureInput,
} from "@/lib/process-architect";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function captureFromForm(formData: FormData, current?: Partial<ProcessCaptureInput>): ProcessCaptureInput {
  const value = (key: string, fallback = "") => {
    const raw = formData.get(key);
    return raw === null ? fallback : String(raw).trim().slice(0, 20000);
  };
  return {
    companyContext: value("companyContext", current?.companyContext ?? ""),
    captureBundle: value("captureBundle", current?.captureBundle ?? ""),
    systems: value("systems", current?.systems ?? ""),
    baseline: value("baseline", current?.baseline ?? ""),
    sampleCases: value("sampleCases", current?.sampleCases ?? ""),
    existingArtefacts: value("existingArtefacts", current?.existingArtefacts ?? ""),
    clarifications: value("clarifications", current?.clarifications ?? ""),
  };
}

async function companyRouting(companyId: string) {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: { modelRouting: true },
  });
  return company?.modelRouting ?? null;
}

export async function createProcessBlueprintAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/automations?error=forbidden");
  const title = String(formData.get("title") ?? "").trim().slice(0, 180);
  const processName = String(formData.get("processName") ?? "").trim().slice(0, 180);
  const rawRequestId = String(formData.get("requestId") ?? "").trim();
  const capture = captureFromForm(formData);
  if (title.length < 3) redirect("/automations/new?error=title");
  if (capture.captureBundle.length < 20) redirect("/automations/new?error=capture");

  let requestId: string | null = null;
  if (rawRequestId) {
    const req = await db.request.findFirst({
      where: { id: rawRequestId, companyId: user.companyId },
      select: { id: true },
    });
    if (req) requestId = req.id;
  }

  const row = await db.processBlueprint.create({
    data: {
      companyId: user.companyId,
      requestId,
      title,
      processName: processName || title,
      mode: "full_blueprint",
      status: "draft",
      captureJson: JSON.stringify(capture),
      summary: "Generating blueprint…",
    },
  });
  await db.processBlueprint.update({ where: { id: row.id }, data: { lineageId: row.id } });

  try {
    const result = await generateProcessBlueprint(capture, await companyRouting(user.companyId));
    const process = result.blueprint.process as Record<string, unknown>;
    const steps = Array.isArray(process?.steps) ? process.steps.length : 0;
    const questions = Array.isArray(result.blueprint.open_questions) ? result.blueprint.open_questions.length : 0;
    const conf = Number(result.blueprint.confidence ?? 0);
    await db.processBlueprint.update({
      where: { id: row.id },
      data: {
        status: "ready",
        blueprintJson: JSON.stringify(result.blueprint),
        model: result.model,
        processName:
          String((result.blueprint.capture_summary as Record<string, unknown> | undefined)?.process_name ?? "") ||
          processName ||
          title,
        summary: `${steps} step${steps === 1 ? "" : "s"} · ${questions} open question${questions === 1 ? "" : "s"} · confidence ${Math.round(conf * 100)}%`,
        error: "",
      },
    });
    await db.pipelineEvent
      .create({
        data: {
          requestId: requestId ?? "",
          stage: "process_architecture",
          level: "info",
          message: `Process-to-Agent blueprint created: ${title}`,
        },
      })
      .catch(() => null);
  } catch (err) {
    await db.processBlueprint.update({
      where: { id: row.id },
      data: { status: "error", error: (err as Error).message.slice(0, 1000), summary: "Blueprint generation failed." },
    });
  }
  revalidatePath("/automations");
  redirect(`/automations/${row.id}`);
}

export async function regenerateProcessBlueprintAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/automations?error=forbidden");
  const id = String(formData.get("id") ?? "");
  const row = await db.processBlueprint.findFirst({ where: { id, companyId: user.companyId } });
  if (!row) redirect("/automations");
  const previous = parseJson<ProcessCaptureInput>(row.captureJson, {
    companyContext: "",
    captureBundle: "",
    systems: "",
    baseline: "",
    sampleCases: "",
    existingArtefacts: "",
  });
  const capture = captureFromForm(formData, previous);
  if (capture.captureBundle.length < 20) redirect(`/automations/${id}?error=capture`);
  const maxVersion = await db.processBlueprint.aggregate({
    where: { companyId: user.companyId, lineageId: row.lineageId || row.id },
    _max: { version: true },
  });
  const next = await db.processBlueprint.create({
    data: {
      companyId: user.companyId,
      requestId: row.requestId,
      lineageId: row.lineageId || row.id,
      title: row.title,
      processName: row.processName,
      mode: "full_blueprint",
      status: "draft",
      version: (maxVersion._max.version ?? row.version) + 1,
      captureJson: JSON.stringify(capture),
      summary: "Generating blueprint…",
    },
  });
  try {
    const result = await generateProcessBlueprint(capture, await companyRouting(user.companyId));
    const process = result.blueprint.process as Record<string, unknown>;
    const steps = Array.isArray(process?.steps) ? process.steps.length : 0;
    const questions = Array.isArray(result.blueprint.open_questions) ? result.blueprint.open_questions.length : 0;
    const conf = Number(result.blueprint.confidence ?? 0);
    await db.processBlueprint.update({
      where: { id: next.id },
      data: {
        status: "ready",
        blueprintJson: JSON.stringify(result.blueprint),
        model: result.model,
        processName:
          String((result.blueprint.capture_summary as Record<string, unknown> | undefined)?.process_name ?? "") ||
          row.processName,
        summary: `${steps} step${steps === 1 ? "" : "s"} · ${questions} open question${questions === 1 ? "" : "s"} · confidence ${Math.round(conf * 100)}%`,
        error: "",
      },
    });
  } catch (err) {
    await db.processBlueprint.update({
      where: { id: next.id },
      data: { status: "error", error: (err as Error).message.slice(0, 1000), summary: "Blueprint generation failed." },
    });
  }
  revalidatePath("/automations");
  redirect(`/automations/${next.id}`);
}

export async function askNextBlueprintQuestionAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/automations?error=forbidden");
  const id = String(formData.get("id") ?? "");
  const row = await db.processBlueprint.findFirst({ where: { id, companyId: user.companyId } });
  if (!row) redirect("/automations");
  const capture = parseJson<ProcessCaptureInput>(row.captureJson, {
    companyContext: "",
    captureBundle: "",
    systems: "",
    baseline: "",
    sampleCases: "",
    existingArtefacts: "",
  });
  try {
    const result = await askNextProcessQuestion(capture, await companyRouting(user.companyId));
    await db.processBlueprint.update({
      where: { id: row.id },
      data: { questionJson: JSON.stringify(result.question), mode: "next_question", model: result.model },
    });
  } catch (err) {
    await db.processBlueprint.update({
      where: { id: row.id },
      data: { error: (err as Error).message.slice(0, 1000) },
    });
  }
  revalidatePath(`/automations/${id}`);
  redirect(`/automations/${id}#questions`);
}

export async function answerBlueprintQuestionAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/automations?error=forbidden");
  const id = String(formData.get("id") ?? "");
  const row = await db.processBlueprint.findFirst({ where: { id, companyId: user.companyId } });
  if (!row) redirect("/automations");
  const answer = String(formData.get("answer") ?? "").trim().slice(0, 4000);
  if (!answer) redirect(`/automations/${id}#questions`);
  const pending = parseJson<{ question?: string; for?: string }>(row.questionJson, {});
  const capture = parseJson<ProcessCaptureInput>(row.captureJson, {
    companyContext: "",
    captureBundle: "",
    systems: "",
    baseline: "",
    sampleCases: "",
    existingArtefacts: "",
  });
  const line = `${pending.for ? `[${pending.for}] ` : ""}${pending.question || "Question"}: ${answer}`;
  capture.clarifications = `${capture.clarifications ? `${capture.clarifications}\n` : ""}${line}`;
  await db.processBlueprint.update({
    where: { id: row.id },
    data: { captureJson: JSON.stringify(capture), questionJson: "{}" },
  });
  revalidatePath(`/automations/${id}`);
  redirect(`/automations/${id}#questions`);
}

export async function approveProcessBlueprintAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.runPipeline(user.role)) redirect("/automations?error=forbidden");
  const id = String(formData.get("id") ?? "");
  const decision = String(formData.get("decision") ?? "approved") === "rejected" ? "rejected" : "approved";
  const note = String(formData.get("note") ?? "").trim().slice(0, 2000);
  const row = await db.processBlueprint.findFirst({ where: { id, companyId: user.companyId } });
  if (!row) redirect("/automations");
  await db.processBlueprint.update({
    where: { id: row.id },
    data: {
      status: decision,
      approvalNote: note,
      approvedById: user.id,
      approvedAt: new Date(),
    },
  });
  revalidatePath("/automations");
  revalidatePath(`/automations/${id}`);
  redirect(`/automations/${id}`);
}
