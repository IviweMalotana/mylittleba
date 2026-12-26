/**
 * Generate missing BA outputs for existing requests.
 *
 * Usage: npx tsx scripts/regenerate-ba-outputs.ts <requestId> [requestId...]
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
  const { generateBaOutputs } = await import("../src/lib/ba-autogen");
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
      const result = await generateBaOutputs(request.id, request.companyId);
      console.log(`BA outputs for ${requestId}: generated=${result.generated.join(",") || "none"} skipped=${result.skipped.join(",") || "none"}`);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error("BA output generation failed:", err);
  process.exit(1);
});
