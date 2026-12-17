import { db } from "../db";
import { getCompanyGithubToken } from "../github-token";
import { scanRepoBaseline } from "../knowledge/scanner";
import { recordDesignVersion } from "./graph";
import { releaseDesignProposals } from "./release";

/**
 * Refresh the design truth after a push to the default branch.
 *
 * This is the cheap half of a baseline: it re-reads the code graph (routes,
 * screens, components, entities, APIs) and records a version only if the graph
 * changed. It does not spend AI on the design system or requirements corpus;
 * those stay with the full baseline. Approved proposals whose screens are now
 * in the code are marked released.
 */
export async function refreshDesignTruth(args: {
  companyId: string;
  repo: string;
}): Promise<{
  scanned: boolean;
  versionId: string | null;
  created: boolean;
  released: string[];
  note?: string;
}> {
  const company = await db.company.findUnique({
    where: { id: args.companyId },
    select: { githubAccessToken: true },
  });
  const token = await getCompanyGithubToken(args.companyId);
  if (!token) {
    return { scanned: false, versionId: null, created: false, released: [], note: "no GitHub token" };
  }

  const project = await db.project.findFirst({
    where: { companyId: args.companyId, repoFullName: args.repo },
    select: { id: true },
  });

  await scanRepoBaseline({
    client: { token, repo: args.repo },
    companyId: args.companyId,
    repoFullName: args.repo,
  });

  if (!project) {
    return {
      scanned: true,
      versionId: null,
      created: false,
      released: [],
      note: "no project is linked to this repository",
    };
  }

  const recorded = await recordDesignVersion({
    companyId: args.companyId,
    projectId: project.id,
    repo: args.repo,
  });

  const release = recorded.graph
    ? await releaseDesignProposals({
        companyId: args.companyId,
        projectId: project.id,
        graph: recorded.graph,
        versionId: recorded.version.id,
      })
    : { checked: 0, released: [] };

  return {
    scanned: true,
    versionId: recorded.version.id,
    created: recorded.created,
    released: release.released,
  };
}
