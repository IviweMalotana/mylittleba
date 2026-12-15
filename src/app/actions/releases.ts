"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import {
  runReleaseNotes,
  type ReleaseInputTicket,
} from "@/lib/agents/release";
import type { ReleaseAudience } from "@/lib/domain";
import { parseWritingStyle, resolveWritingStyle } from "@/lib/writing-style";

export type ReleaseFormState = { error?: string } | undefined;

const AUDIENCES: ReleaseAudience[] = ["user", "technical", "internal"];

const createSchema = z.object({
  version: z
    .string()
    .trim()
    .min(1, "Give the release a version")
    .max(60, "Keep the version under 60 characters")
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
      "Use letters, digits, dots, dashes or underscores (e.g. 2026.10.1)."
    ),
  summary: z.string().trim().max(2000, "Keep the summary under 2000 characters").optional(),
});

/** Parse a JSON string array column defensively. */
function parseStringArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

/** Parse the request ids out of a Release.ticketLinks JSON column defensively. */
function parseTicketRequestIds(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      return typeof record.requestId === "string" ? [record.requestId] : [];
    });
  } catch {
    return [];
  }
}

/**
 * Draft the three audience notes from the selected DONE requests, then persist
 * the Release plus one ReleaseNote per audience (user / technical / internal).
 */
export async function createRelease(
  _prev: ReleaseFormState,
  formData: FormData
): Promise<ReleaseFormState> {
  const user = await requireUser();
  if (!can.manageCompany(user.role) && !can.runPipeline(user.role)) {
    return { error: "Your role can't create releases." };
  }

  const parsed = createSchema.safeParse({
    version: String(formData.get("version") ?? ""),
    summary: String(formData.get("summary") ?? ""),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid release." };
  }

  const requestIds = Array.from(
    new Set(
      formData
        .getAll("requestIds")
        .map((id) => String(id).trim())
        .filter(Boolean)
    )
  ).slice(0, 50);
  if (requestIds.length === 0) {
    return { error: "Choose at least one completed request for this release." };
  }

  const version = parsed.data.version;
  const existing = await db.release.findFirst({
    where: { companyId: user.companyId, version },
    select: { id: true },
  });
  if (existing) {
    return { error: `A release with version ${version} already exists.` };
  }

  const [company, requests, priorReleases] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { modelRouting: true, writingStyleConfig: true },
    }),
    db.request.findMany({
      where: {
        companyId: user.companyId,
        status: { in: ["READY_FOR_DEV", "DONE"] },
        id: { in: requestIds },
      },
      include: {
        brd: { select: { gherkin: true, acceptanceCriteria: true } },
        pullReq: { select: { url: true } },
      },
      orderBy: { title: "asc" },
    }),
    db.release.findMany({
      where: { companyId: user.companyId },
      select: { ticketLinks: true },
    }),
  ]);

  if (requests.length === 0) {
    return {
      error:
        "None of the selected requests are development-ready in this workspace, so there is nothing to release.",
    };
  }

  const alreadyReleased = new Set(
    priorReleases.flatMap((release) => parseTicketRequestIds(release.ticketLinks))
  );
  const duplicate = requests.find((request) => alreadyReleased.has(request.id));
  if (duplicate) {
    return {
      error: `“${duplicate.title}” is already included in another release. Refresh and choose again.`,
    };
  }

  const tickets: ReleaseInputTicket[] = requests.map((request) => ({
    requestId: request.id,
    title: request.title,
    type: request.type,
    gherkin: request.brd?.gherkin ?? "",
    acceptanceCriteria: parseStringArray(request.brd?.acceptanceCriteria),
    prUrl: request.pullReq?.url,
  }));

  let notes: Record<ReleaseAudience, string>;
  try {
    const writingStyle = resolveWritingStyle(
      parseWritingStyle(company?.writingStyleConfig)
    );
    const result = await runReleaseNotes(
      tickets,
      company?.modelRouting ?? null,
      writingStyle.promptBlock
    );
    notes = result.notes;
  } catch {
    // The agent already falls back when no provider is configured; this is a
    // last-resort deterministic draft so a release can still be recorded.
    const list = tickets.map((ticket) => `- ${ticket.title}`).join("\n");
    notes = {
      user: `What's new\n\n${list || "No customer-visible changes in this release."}`,
      technical: `Changelog\n\n${list || "(no requests)"}`,
      internal: `Release ${version}: ${tickets.length} development-ready request(s).`,
    };
  }

  const projectIds = Array.from(
    new Set(
      requests
        .map((request) => request.projectId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const projectId = projectIds.length === 1 ? projectIds[0] : null;

  const ticketLinks = requests.map((request) => ({
    requestId: request.id,
    prUrl: request.pullReq?.url ?? null,
    title: request.title,
  }));

  await db.release.create({
    data: {
      companyId: user.companyId,
      projectId,
      version,
      summary: parsed.data.summary ?? "",
      ticketLinks: JSON.stringify(ticketLinks),
      notes: {
        create: AUDIENCES.map((audience) => ({
          audience,
          body: (notes[audience] ?? "").trim() || "—",
        })),
      },
    },
  });

  revalidatePath("/releases");
  redirect("/releases");
}

/** Stamp publishedAt exactly once. Publishing is a company-admin action. */
export async function publishRelease(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role) && !can.runPipeline(user.role)) return;

  const releaseId = String(formData.get("releaseId") ?? "").trim();
  if (!releaseId) return;

  const release = await db.release.findFirst({
    where: { id: releaseId, companyId: user.companyId },
    select: { id: true, publishedAt: true },
  });
  if (!release || release.publishedAt) return;

  await db.release.update({
    where: { id: release.id },
    data: { publishedAt: new Date() },
  });
  revalidatePath("/releases");
}
