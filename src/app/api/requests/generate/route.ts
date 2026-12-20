import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { db } from "@/lib/db";
import { enqueueGenerateKind } from "@/lib/queue";
import { logEvent } from "@/lib/agents/orchestrator";

export const dynamic = "force-dynamic";

const KINDS = ["code", "design", "uml", "stories", "tests", "release", "bugs"];

/** Stable POST endpoint for manually generating one request output. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
  const form = await req.formData();
  const requestId = String(form.get("requestId") ?? "");
  const kind = String(form.get("kind") ?? "");
  const request = await db.request.findFirst({
    where: { id: requestId, companyId: user.companyId },
    select: { id: true },
  });
  if (!request) return NextResponse.redirect(new URL("/dashboard", env.APP_URL), 303);
  if (!can.runPipeline(user.role) && !can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL(`/requests/${requestId}`, env.APP_URL), 303);
  }
  if (!KINDS.includes(kind)) {
    return NextResponse.redirect(new URL(`/requests/${requestId}`, env.APP_URL), 303);
  }
  const activeJobs = await db.job.findMany({
    where: { requestId, kind: "generate_kind", status: { in: ["queued", "running"] } },
    select: { payload: true },
  });
  const alreadyQueued = activeJobs.some((job) => {
    try {
      return (JSON.parse(job.payload ?? "{}") as { kind?: string }).kind === kind;
    } catch {
      return false;
    }
  });
  if (!alreadyQueued) {
    await logEvent(requestId, "changes", `Generating ${kind} output on demand.`);
    await enqueueGenerateKind(kind, requestId);
  }
  revalidatePath(`/requests/${requestId}`);
  return NextResponse.redirect(new URL(`/requests/${requestId}`, env.APP_URL), 303);
}
