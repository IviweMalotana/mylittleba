/**
 * Re-run release notes for existing requests and refresh their feature output.
 *
 * Usage: npx tsx scripts/regenerate-request-release.ts <requestId> [requestId...]
 */

import { loadLocalEnv } from "./load-env";

loadLocalEnv();

async function main() {
  const ids = process.argv.slice(2).filter(Boolean);
  if (ids.length === 0) {
    console.error("Provide one or more request IDs.");
    process.exit(1);
  }
  const { db } = await import("../src/lib/db");
  const { generateFeatureChanges } = await import("../src/lib/feature-changes");
  const { withAiUsage } = await import("../src/lib/ai/usage");
  try {
    for (const requestId of ids) {
      const request = await db.request.findUnique({
        where: { id: requestId },
        select: { id: true, companyId: true },
      });
      if (!request) {
        console.log(`skip ${requestId}: request missing`);
        continue;
      }
      await withAiUsage(
        { companyId: request.companyId, requestId: request.id, kind: "feature-changes" },
        () => generateFeatureChanges(request.companyId, request.id, { kinds: ["release"] })
      );
      console.log(`regenerated release notes for ${requestId}`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error("Regeneration failed:", err);
  process.exit(1);
});
