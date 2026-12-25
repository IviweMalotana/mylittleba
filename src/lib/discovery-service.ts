import { db } from "./db";
import { logEvent } from "./agents/orchestrator";
import { nextDiscoveryStep } from "./agents/discovery";
import {
  parseMethodologySelection,
  resolveMethodology,
} from "./methodology/catalog";
import { parseWritingStyle, resolveWritingStyle } from "./writing-style";

export async function loadDiscovery(requestId: string, companyId: string) {
  return db.request.findFirst({
    where: { id: requestId, companyId },
    include: { discoveryTurns: { orderBy: { createdAt: "asc" } } },
  });
}

/**
 * Run one senior-BA interview turn: inspect the request, transcript and prior
 * questions, then persist either the next sharp question (with options and a
 * recommendation) or mark the brief ready for human confirmation.
 */
export async function advanceDiscovery(
  requestId: string,
  companyId: string,
  request: Awaited<ReturnType<typeof loadDiscovery>>
): Promise<void> {
  if (!request) return;

  const company = await db.company.findUnique({
    where: { id: companyId },
    select: {
      modelRouting: true,
      methodologyConfig: true,
      writingStyleConfig: true,
    },
  });
  const { getCompanyContext } = await import("./knowledge/context");
  const { baselinePrompt } = await import("./baseline/context");
  const companyContext = [
    await getCompanyContext(companyId),
    await baselinePrompt(companyId, request.projectId),
  ]
    .filter(Boolean)
    .join("\n\n");
  const methodology = resolveMethodology(
    parseMethodologySelection(company?.methodologyConfig)
  );
  const writingStyle = resolveWritingStyle(
    parseWritingStyle(company?.writingStyleConfig)
  );

  const decision = await nextDiscoveryStep({
    title: request.title,
    description: request.description,
    transcript: request.discoveryTranscript,
    turns: request.discoveryTurns.map((t) => ({
      role: t.role,
      content: t.content,
      stakeholder: t.stakeholder,
    })),
    routing: company?.modelRouting ?? null,
    companyContext,
    methodologyPrompt: methodology.promptBlock,
    writingStylePrompt: writingStyle.promptBlock,
  });

  if (decision.status === "question" && decision.question) {
    await db.$transaction([
      db.discoveryTurn.create({
        data: {
          requestId,
          role: "agent",
          content: decision.question,
          source: "text",
          reason: decision.reason ?? "",
          options: JSON.stringify(decision.options ?? []),
          recommendation: decision.recommendation ?? "",
          stakeholder: decision.forStakeholder ?? "",
          suggestedStakeholders: JSON.stringify(decision.suggestedStakeholders ?? []),
        },
      }),
      db.request.update({
        where: { id: requestId },
        data: { discoveryState: "questioning", discoveryBrief: decision.summary },
      }),
    ]);
    await logEvent(
      requestId,
      "discovery",
      `Clarifying question asked (${decision.model}).`,
      {
        reason: decision.reason,
        options: decision.options ?? [],
        openItems: decision.openItems,
        model: decision.model,
      }
    );
    return;
  }

  await db.request.update({
    where: { id: requestId },
    data: { discoveryState: "ready", discoveryBrief: decision.summary },
  });
  await logEvent(
    requestId,
    "discovery",
    `Every open point is answered (${decision.model}). Brief ready for the stakeholder to confirm.`
  );
}

/** Start the interview immediately after a request is filed. */
export async function beginDiscovery(requestId: string, companyId: string): Promise<void> {
  const request = await loadDiscovery(requestId, companyId);
  if (!request) return;
  if (request.discoveryState === "confirmed") return;
  const hasAgentQuestion = request.discoveryTurns.some((turn) => turn.role === "agent");
  if (hasAgentQuestion) return;
  await advanceDiscovery(requestId, companyId, request);
}
