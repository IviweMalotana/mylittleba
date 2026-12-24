/**
 * Re-run the code-grounded diagram suite for existing requests and refresh
 * their UML before/after feature output.
 *
 * Usage: npx tsx scripts/regenerate-request-diagrams.ts <requestId> [requestId...]
 */

import { loadLocalEnv } from "./load-env";

loadLocalEnv();

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function main() {
  const ids = process.argv.slice(2).filter(Boolean);
  if (ids.length === 0) {
    console.error("Provide one or more request IDs.");
    process.exit(1);
  }
  const { db } = await import("../src/lib/db");
  const { buildContext } = await import("../src/lib/agents/orchestrator");
  const { runDiagramSuite } = await import("../src/lib/agents/diagrams");
  const { generateFeatureChanges } = await import("../src/lib/feature-changes");
  const { withAiUsage } = await import("../src/lib/ai/usage");
  try {
    for (const requestId of ids) {
      const request = await db.request.findUnique({
        where: { id: requestId },
        include: { brd: true, plan: true },
      });
      if (!request || !request.brd) {
        console.log(`skip ${requestId}: request or BRD missing`);
        continue;
      }
      const brd = {
        narrative: request.brd.narrative,
        gherkin: request.brd.gherkin,
        acceptanceCriteria: parseJson<string[]>(request.brd.acceptanceCriteria, []),
        devOpsNotes: parseJson<string[]>(request.brd.devOpsNotes, []),
        model: request.brd.model,
      };
      const plan = {
        summary: request.plan?.summary ?? request.description,
        steps: parseJson<string[]>(request.plan?.steps, []),
        files: parseJson<string[]>(request.plan?.files, []),
      };
      const ctx = await buildContext(request);
      await withAiUsage(
        {
          companyId: request.companyId,
          requestId: request.id,
          kind: "diagram-suite",
          role: "ba",
        },
        () => runDiagramSuite(ctx, plan, brd)
      );
      await withAiUsage(
        { companyId: request.companyId, requestId: request.id, kind: "feature-changes" },
        () => generateFeatureChanges(request.companyId, request.id, { kinds: ["uml"] })
      );
      console.log(`regenerated diagrams + UML output for ${requestId}`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error("Regeneration failed:", err);
  process.exit(1);
});
