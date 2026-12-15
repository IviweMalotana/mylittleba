import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  buildTraceability,
  traceabilityCsv,
  type TraceabilityRun,
  type TraceabilityStory,
} from "@/lib/artefacts";
import { slugify } from "@/lib/handover";

export const dynamic = "force-dynamic";

function parseArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

function ruleCount(json: string | null | undefined): number {
  if (!json) return 0;
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.length : 0;
  } catch {
    return 0;
  }
}

/** Export the requirements traceability matrix as CSV. */
export async function GET(
  _req: Request,
  props: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const params = await props.params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const request = await db.request.findFirst({
    where: { id: params.id, companyId: user.companyId },
    include: {
      brd: true,
      stories: { orderBy: { sortOrder: "asc" } },
      deliveryTasks: { orderBy: { sortOrder: "asc" } },
      validationRuns: { orderBy: { createdAt: "desc" }, take: 40 },
      approvals: true,
    },
  });
  if (!request) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const stories: TraceabilityStory[] = request.stories.map((story) => ({
    key: story.key,
    title: story.title,
    acceptance: parseArray(story.acceptance),
    qaRuleCount: ruleCount(story.qaRules),
  }));
  const routeStoryKeyById = new Map(request.stories.map((story) => [story.id, story.key]));
  const runs: TraceabilityRun[] = request.validationRuns.map((run) => ({
    storyId: run.storyId ? (routeStoryKeyById.get(run.storyId) ?? null) : null,
    status: run.status,
    phase: run.phase,
  }));

  const rows = buildTraceability({
    criteria: parseArray(request.brd?.acceptanceCriteria),
    stories,
    tasks: request.deliveryTasks.map((task) => ({
      role: task.role,
      status: task.status,
      title: task.title,
    })),
    runs,
    approved: request.approvals.some(
      (approval) => approval.decision.toUpperCase() === "ACCEPTED"
    ),
  });

  const csv = traceabilityCsv(rows);
  return new NextResponse(csv, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="MyLittleBA-traceability-${slugify(request.title)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
