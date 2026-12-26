import { db } from "./db";
import { loadBaSeed } from "./ba-seed";
import {
  generateBusinessCase,
  generateChangePack,
  generateUatPack,
} from "./artefacts";
import { BA_PLAN_KIND, generateBaWorkspace } from "./ba-workspace";
import { withAiUsage } from "./ai/usage";

const BA_OUTPUT_KINDS = ["business-case", "uat-pack", "change-pack", BA_PLAN_KIND] as const;

/**
 * Generate any missing BA outputs for a request as part of the automatic
 * change pack: business case, UAT pack, change/training pack and the BA plan
 * (measurement, compliance, adoption and system dependencies).
 * Existing artefacts are left untouched so manual edits and UAT results survive.
 */
export async function generateBaOutputs(
  requestId: string,
  companyId: string
): Promise<{ generated: string[]; skipped: string[] }> {
  const seed = await loadBaSeed(requestId, companyId);
  if (!seed) return { generated: [], skipped: [...BA_OUTPUT_KINDS] };

  const existing = await db.requestArtefact.findMany({
    where: { requestId, kind: { in: [...BA_OUTPUT_KINDS] } },
    select: { kind: true },
  });
  const have = new Set(existing.map((row) => row.kind));
  const generated: string[] = [];
  const skipped: string[] = [];

  const run = async (
    kind: string,
    role: "ba" | "qa" | "docs",
    fn: () => Promise<{ payload: unknown; model: string }>
  ) => {
    if (have.has(kind)) {
      skipped.push(kind);
      return;
    }
    try {
      const result = await withAiUsage(
        { companyId, requestId, kind: `ba-auto-${kind}`, role },
        fn
      );
      await db.requestArtefact.upsert({
        where: { requestId_kind: { requestId, kind } },
        create: {
          requestId,
          kind,
          payload: JSON.stringify(result.payload),
          model: result.model,
          status: "ready",
        },
        update: {
          payload: JSON.stringify(result.payload),
          model: result.model,
          status: "ready",
          generatedAt: new Date(),
        },
      });
      generated.push(kind);
    } catch (err) {
      console.warn(`[ba-autogen] ${kind} failed:`, (err as Error).message);
    }
  };

  await run("business-case", "ba", () => generateBusinessCase(seed));
  await run("uat-pack", "qa", () => generateUatPack(seed));
  await run("change-pack", "docs", () => generateChangePack(seed));
  await run(BA_PLAN_KIND, "ba", () => generateBaWorkspace(seed));

  return { generated, skipped };
}
