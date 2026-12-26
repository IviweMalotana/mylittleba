"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { withAiUsage } from "@/lib/ai/usage";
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

function safeRevalidate(path: string) {
  try {
    revalidatePath(path);
  } catch {
    // Revalidation is best-effort from a background step; the page is dynamic.
  }
}

/**
 * Generate a blueprint after the HTTP response has been sent. The full
 * blueprint can take a minute or more on a large capture bundle, so the page
 * must not hold the request open (browser navigation or deploys can abort it).
 */
async function runBlueprintInBackground(args: {
  rowId: string;
  companyId: string;
  requestId: string | null;
  actorId: string;
  capture: ProcessCaptureInput;
  title: string;
  processName: string;
}) {
  try {
    const routing = await companyRouting(args.companyId);
    const result = await withAiUsage(
      { companyId: args.companyId, requestId: args.requestId, actorId: args.actorId },
      () => generateProcessBlueprint(args.capture, routing)
    );
    const process = result.blueprint.process as Record<string, unknown>;
    const steps = Array.isArray(process?.steps) ? process.steps.length : 0;
    const questions = Array.isArray(result.blueprint.open_questions)
      ? result.blueprint.open_questions.length
      : 0;
    const conf = Number(result.blueprint.confidence ?? 0);
    await db.processBlueprint.update({
      where: { id: args.rowId },
      data: {
        status: "ready",
        blueprintJson: JSON.stringify(result.blueprint),
        model: result.model,
        processName:
          String(
            (result.blueprint.capture_summary as Record<string, unknown> | undefined)?.process_name ?? ""
          ) ||
          args.processName ||
          args.title,
        summary: `${steps} step${steps === 1 ? "" : "s"} · ${questions} open question${questions === 1 ? "" : "s"} · confidence ${Math.round(conf * 100)}%`,
        error: "",
      },
    });
    if (args.requestId) {
      await db.pipelineEvent
        .create({
          data: {
            requestId: args.requestId,
            stage: "process_architecture",
            level: "info",
            message: `Process-to-Agent blueprint created: ${args.title}`,
          },
        })
        .catch(() => null);
    }
  } catch (err) {
    await db.processBlueprint
      .update({
        where: { id: args.rowId },
        data: {
          status: "error",
          error: (err as Error).message.slice(0, 1000),
          summary: "Blueprint generation failed.",
        },
      })
      .catch(() => null);
  }
  safeRevalidate("/automations");
  safeRevalidate(`/automations/${args.rowId}`);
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
      status: "generating",
      captureJson: JSON.stringify(capture),
      summary: "Generating blueprint…",
    },
  });
  await db.processBlueprint.update({ where: { id: row.id }, data: { lineageId: row.id } });

  const args = {
    rowId: row.id,
    companyId: user.companyId,
    requestId,
    actorId: user.id,
    capture,
    title,
    processName,
  };
  after(async () => {
    await runBlueprintInBackground(args);
  });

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
  const lineageId = row.lineageId || row.id;
  const maxVersion = await db.processBlueprint.aggregate({
    where: { companyId: user.companyId, lineageId },
    _max: { version: true },
  });
  const next = await db.processBlueprint.create({
    data: {
      companyId: user.companyId,
      requestId: row.requestId,
      lineageId,
      title: row.title,
      processName: row.processName,
      mode: "full_blueprint",
      status: "generating",
      version: (maxVersion._max.version ?? row.version) + 1,
      captureJson: JSON.stringify(capture),
      summary: "Generating blueprint…",
    },
  });

  const args = {
    rowId: next.id,
    companyId: user.companyId,
    requestId: row.requestId,
    actorId: user.id,
    capture,
    title: row.title,
    processName: row.processName,
  };
  after(async () => {
    await runBlueprintInBackground(args);
  });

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
    const routing = await companyRouting(user.companyId);
    const result = await withAiUsage(
      { companyId: user.companyId, requestId: row.requestId, actorId: user.id },
      () => askNextProcessQuestion(capture, routing)
    );
    await db.processBlueprint.update({
      where: { id: row.id },
      data: { questionJson: JSON.stringify(result.question), mode: "next_question", model: result.model, error: "" },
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
