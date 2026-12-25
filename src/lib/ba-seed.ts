import { db } from "./db";
import type { ArtefactSeed } from "./artefacts";
import { parseMethodologySelection, resolveMethodology } from "./methodology/catalog";
import { parseWritingStyle, resolveWritingStyle } from "./writing-style";

function parseArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

/** Load the request context needed by BA-workspace generators. */
export async function loadBaSeed(requestId: string, companyId: string): Promise<ArtefactSeed | null> {
  const request = await db.request.findFirst({
    where: { id: requestId, companyId },
    include: {
      brd: true,
      plan: true,
      productDecision: true,
      stories: { orderBy: { sortOrder: "asc" } },
      company: {
        select: {
          name: true,
          about: true,
          voice: true,
          writingStyleConfig: true,
          methodologyConfig: true,
          modelRouting: true,
        },
      },
    },
  });
  if (!request) return null;
  const methodology = resolveMethodology(
    parseMethodologySelection(request.company.methodologyConfig)
  );
  const writingStyle = resolveWritingStyle(
    parseWritingStyle(request.company.writingStyleConfig)
  );
  return {
    title: request.title,
    description: request.description,
    type: request.type,
    brief: request.discoveryBrief,
    brdNarrative: request.brd?.narrative ?? "",
    gherkin: request.brd?.gherkin ?? "",
    criteria: parseArray(request.brd?.acceptanceCriteria),
    stories: request.stories.map((story) => ({
      key: story.key,
      title: story.title,
      asA: story.asA,
      iWant: story.iWant,
      soThat: story.soThat,
      acceptance: parseArray(story.acceptance),
    })),
    planSummary: request.plan?.summary ?? "",
    planSteps: parseArray(request.plan?.steps),
    productDecision: request.productDecision?.decision ?? null,
    companyName: request.company.name,
    companyAbout: request.company.about,
    companyVoice: request.company.voice,
    writingStyleBlock: writingStyle.promptBlock,
    methodologyBlock: methodology.promptBlock,
    routing: request.company.modelRouting,
  };
}
