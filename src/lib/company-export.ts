import { db } from "./db";

/**
 * Workspace export (GDPR Art. 20 / POPIA access).
 *
 * Builds one JSON document with the customer's own content. Secrets are not
 * included: GitHub/Jira tokens, the QA password and share-link
 * tokens are credentials, not customer data. Share links are exported as
 * metadata (expiry/revocation), never as usable URLs.
 */

const MAX_REQUESTS = 1000;

export interface WorkspaceExport {
  format: "MyLittleBA.workspace.v1";
  exportedAt: string;
  company: Record<string, unknown>;
  members: unknown[];
  requests: unknown[];
  knowledge: unknown[];
  assets: unknown[];
  projects: unknown[];
  releases: unknown[];
  requirements: unknown[];
}

export async function buildWorkspaceExport(companyId: string): Promise<WorkspaceExport | null> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: {
      id: true,
      name: true,
      slug: true,
      createdAt: true,
      about: true,
      voice: true,
      methodologyConfig: true,
      writingStyleConfig: true,
      githubConnected: true,
      githubLogin: true,
      githubDefaultRepo: true,
      appBaseUrl: true,
      previewUrlTemplate: true,
      requireBrowserVerification: true,
      deletionRequestedAt: true,
      deletionScheduledFor: true,
      // Never selected: githubAccessToken, appTestPasswordCipher.
    },
  });
  if (!company) return null;

  const [members, requests, knowledge, assets, projects, releases, requirements] =
    await Promise.all([
      db.membership.findMany({
        where: { companyId },
        select: {
          role: true,
          createdAt: true,
          user: { select: { id: true, name: true, email: true, createdAt: true } },
        },
      }),
      db.request.findMany({
        where: { companyId },
        orderBy: { createdAt: "asc" },
        take: MAX_REQUESTS,
        select: {
          id: true,
          title: true,
          description: true,
          type: true,
          status: true,
          priority: true,
          createdAt: true,
          updatedAt: true,
          discoveryBrief: true,
          designPrototypeUrl: true,
          brd: true,
          approvals: true,
          plan: true,
          build: true,
          productDecision: true,
          deliveryTasks: true,
          agentRuns: true,
          checks: true,
          pullReq: true,
          events: true,
          questions: true,
          stakeholderLinks: {
            select: {
              id: true,
              createdAt: true,
              expiresAt: true,
              revokedAt: true,
              // token intentionally excluded
            },
          },
          stakeholderFeedback: {
            select: {
              name: true,
              email: true,
              decision: true,
              comment: true,
              createdAt: true,
            },
          },
          impact: true,
          uxCheck: true,
          discoveryTurns: true,
        },
      }),
      db.knowledgeItem.findMany({
        where: { companyId },
        select: { id: true, kind: true, title: true, content: true, source: true, createdAt: true },
      }),
      db.companyAsset.findMany({
        where: { companyId },
        select: {
          id: true,
          kind: true,
          title: true,
          description: true,
          content: true,
          url: true,
          metadata: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      db.project.findMany({
        where: { companyId },
        select: {
          id: true,
          name: true,
          slug: true,
          repoFullName: true,
          jiraProjectKey: true,
          baselineAt: true,
          createdAt: true,
        },
      }),
      db.release.findMany({
        where: { companyId },
        select: {
          id: true,
          version: true,
          summary: true,
          ticketLinks: true,
          publishedAt: true,
          createdAt: true,
          notes: { select: { audience: true, body: true } },
        },
      }),
      db.requirementDoc.findMany({
        where: { companyId },
        select: {
          reqId: true,
          repo: true,
          category: true,
          title: true,
          status: true,
          version: true,
          related: true,
          codeAreas: true,
          body: true,
          filePath: true,
          updatedAt: true,
        },
      }),
    ]);

  return {
    format: "MyLittleBA.workspace.v1",
    exportedAt: new Date().toISOString(),
    company,
    members,
    requests,
    knowledge,
    assets,
    projects,
    releases,
    requirements,
  };
}
