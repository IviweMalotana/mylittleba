import { db } from "./db";
import { getCompanyGithubToken } from "./github-token";
import { runBuilder } from "./agents/builder";
import { runPr } from "./agents/pr";
import { buildPreviewUrl } from "./agents/preview";
import type { AgentContext, BrdResult, PlanResult } from "./agents/types";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Build the requested change on a separate GitHub branch and open a PR for
 * review. Never touches the default branch. Runs in the background worker.
 */
export async function runDemoBuild(buildId: string): Promise<string> {
  const build = await db.demoBuild.findUnique({
    where: { id: buildId },
    include: {
      request: {
        include: {
          brd: true,
          plan: true,
        },
      },
    },
  });
  if (!build) return "missing";
  if (build.status !== "queued") return "skipped";

  await db.demoBuild.update({
    where: { id: build.id },
    data: { status: "running", startedAt: new Date(), error: null },
  });

  try {
    const request = build.request;
    const company = await db.company.findUnique({
      where: { id: build.companyId },
      select: {
        githubDefaultRepo: true,
        appBaseUrl: true,
        appLoginPath: true,
        previewUrlTemplate: true,
      },
    });
    const token = await getCompanyGithubToken(build.companyId);
    const repo = company?.githubDefaultRepo ?? null;
    if (!token || !repo) {
      throw new Error("Connect GitHub and choose a repository in Settings first.");
    }
    if (!request.brd) throw new Error("A BRD is required before building a demo branch.");
    if (!request.plan) throw new Error("A plan is required before building a demo branch.");

    const brd: BrdResult = {
      narrative: request.brd.narrative,
      gherkin: request.brd.gherkin,
      acceptanceCriteria: parseJson<string[]>(request.brd.acceptanceCriteria, []),
      devOpsNotes: parseJson<string[]>(request.brd.devOpsNotes, []),
      model: request.brd.model,
    };
    const plan: PlanResult = {
      summary: request.plan.summary,
      steps: parseJson<string[]>(request.plan.steps, []),
      files: parseJson<string[]>(request.plan.files, []),
    };

    const log = async (message: string, data?: unknown) => {
      await db.pipelineEvent
        .create({
          data: {
            requestId: request.id,
            stage: "demo_build",
            message,
            data: data === undefined ? null : JSON.stringify(data),
          },
        })
        .catch(() => null);
    };

    const ctx: AgentContext = {
      request,
      repo,
      githubToken: token,
      appBaseUrl: company?.appBaseUrl ?? null,
      appLoginPath: company?.appLoginPath ?? null,
      previewUrlTemplate: company?.previewUrlTemplate ?? null,
      log,
    };

    await log(`Building demo change on a separate branch for ${repo}.`);
    const result = await runBuilder(ctx, plan, brd);
    if (!result.committed) {
      throw new Error(result.summary || "The builder did not commit any code changes.");
    }
    const pr = await runPr(ctx, result, brd);
    const previewUrl =
      company?.previewUrlTemplate
        ? buildPreviewUrl(company.previewUrlTemplate, result.branch, repo)
        : "";
    const status = pr.number ? "pushed" : "error";
    const error = pr.number
      ? null
      : "Code was pushed to the branch, but GitHub did not return a pull request URL.";
    await db.demoBuild.update({
      where: { id: build.id },
      data: {
        status,
        branch: result.branch,
        prUrl: pr.url,
        prNumber: pr.number,
        previewUrl,
        summary: result.summary,
        filesJson: JSON.stringify(result.filesChanged),
        error,
        finishedAt: new Date(),
      },
    });
    await log(
      pr.number
        ? `Opened PR #${pr.number} for branch ${result.branch}.`
        : `Pushed branch ${result.branch}; PR URL: ${pr.url}`,
      { branch: result.branch, prUrl: pr.url, prNumber: pr.number, files: result.filesChanged }
    );
    return JSON.stringify({ branch: result.branch, prUrl: pr.url, prNumber: pr.number });
  } catch (err) {
    const message = (err as Error).message.slice(0, 500);
    await db.demoBuild.update({
      where: { id: build.id },
      data: {
        status: "error",
        summary: "Demo branch build failed.",
        error: message,
        finishedAt: new Date(),
      },
    });
    await db.pipelineEvent
      .create({
        data: {
          requestId: build.requestId,
          stage: "demo_build",
          level: "error",
          message: `Demo branch build failed: ${message}`,
        },
      })
      .catch(() => null);
    return "error";
  }
}
