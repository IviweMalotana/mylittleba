import { db } from "./db";
import { getCompanyGithubToken } from "./github-token";
import { commitFiles, createPr, getDefaultBranch, type GhClient } from "./github";
import { parseProposalFiles } from "./implementation-policy";
import { activeFeatureEnvironment, ensureFeatureEnvironment } from "./preview-environments";
import { APP_NAME } from "./brand";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Implement the request's current code proposal: push the exact proposed full
 * files to a fresh branch and open a PR for review. Never pushes to the default
 * branch and never merges. Also makes sure the live feature preview exists so
 * the Testing page can run UX checks against the implemented code.
 */
export async function runDemoBuild(buildId: string): Promise<string> {
  const build = await db.demoBuild.findUnique({
    where: { id: buildId },
    include: {
      request: {
        include: {
          brd: { select: { acceptanceCriteria: true } },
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

  const log = async (message: string, level = "info", data?: unknown) => {
    await db.pipelineEvent
      .create({
        data: {
          requestId: build.requestId,
          stage: "implementation",
          level,
          message,
          data: data === undefined ? null : JSON.stringify(data),
        },
      })
      .catch(() => null);
  };

  try {
    const request = build.request;
    const [company, token, codeChange] = await Promise.all([
      db.company.findUnique({
        where: { id: build.companyId },
        select: { githubDefaultRepo: true, githubConnected: true },
      }),
      getCompanyGithubToken(build.companyId),
      db.featureChange.findUnique({
        where: { requestId_kind: { requestId: request.id, kind: "code" } },
        select: { dataJson: true, version: true },
      }),
    ]);
    if (!company?.githubConnected) {
      throw new Error("Connect GitHub in Settings before implementing a code proposal.");
    }
    if (!token) throw new Error("The workspace GitHub connection needs reconnecting.");
    if (!codeChange) {
      throw new Error("No code proposal exists for this request yet.");
    }
    const proposal = parseJson<{ baseSha?: string; repo?: string }>(codeChange.dataJson, {});
    const repo = (proposal.repo || request.repoFullName || company.githubDefaultRepo || "").trim();
    if (!repo) {
      throw new Error("Choose a repository for this workspace in Settings first.");
    }
    const parsed = parseProposalFiles(codeChange.dataJson);
    if (parsed.invalidPaths.length > 0) {
      throw new Error(`The code proposal contains an unsafe file path: ${parsed.invalidPaths[0]}`);
    }
    if (parsed.missingFullContents.length > 0) {
      throw new Error(
        `The code proposal is missing complete file contents for ${parsed.missingFullContents
          .slice(0, 3)
          .join(", ")}. Regenerate the code proposal before implementing.`
      );
    }
    if (parsed.files.length === 0) {
      throw new Error("The code proposal has no complete files to push.");
    }

    const client: GhClient = { token, repo };
    const { base: defaultBranch, baseSha: defaultBaseSha } = await getDefaultBranch(client);
    const branch = `mylittleba/implement-${request.id.slice(-8)}-${Date.now().toString(36).slice(-4)}`;
    const commitMessage = `Implement: ${request.title}`.slice(0, 120);

    await log(
      `Pushing code proposal v${codeChange.version} (${parsed.files.length} file${
        parsed.files.length === 1 ? "" : "s"
      }) to ${branch} in ${repo}.`
    );
    const commitSha = await commitFiles(client, {
      branch,
      baseSha: defaultBaseSha,
      message: commitMessage,
      files: parsed.files,
    });

    const criteria = parseJson<string[]>(request.brd?.acceptanceCriteria, []);
    const prBody = [
      `Implemented by **${APP_NAME}** from the approved code proposal.`,
      "",
      `**Request:** ${request.title}`,
      "",
      request.description,
      "",
      `**Code proposal version:** v${codeChange.version}`,
      `**Files changed (${parsed.files.length}):**`,
      ...parsed.files.map((file) => `- \`${file.path}\``),
      "",
      "### Acceptance criteria",
      ...(criteria.length > 0 ? criteria.map((criterion) => `- [ ] ${criterion}`) : ["- [ ] See request BRD"]),
      "",
      "### Review & testing",
      "- This PR was pushed from the MyLittleBA code proposal and has not been merged.",
      "- Run the implementation UX tests on the request's Testing page before merging.",
      "",
      "> Review before merging. MyLittleBA never auto-merges.",
    ].join("\n");

    const pr = await createPr(client, {
      title: `[${APP_NAME}] ${request.title}`.slice(0, 240),
      head: branch,
      base: defaultBranch,
      body: prBody,
    });

    // Ensure the real feature preview exists so Testing can run UX checks
    // against the implemented branch. Preview failure does not undo the PR.
    let previewUrl = "";
    let previewError: string | null = null;
    try {
      const existing =
        (await activeFeatureEnvironment(request.id, build.companyId).catch(() => null)) ?? null;
      if (existing?.status === "ready" && existing.url) {
        previewUrl = existing.url;
      } else {
        const env = await ensureFeatureEnvironment({
          companyId: build.companyId,
          requestId: request.id,
          repo,
          baseSha:
            typeof proposal.baseSha === "string" && /^[0-9a-f]{40}$/i.test(proposal.baseSha)
              ? proposal.baseSha
              : defaultBaseSha,
          githubToken: token,
          files: parsed.files,
          title: request.title,
        });
        previewUrl = env.url || "";
      }
    } catch (previewErr) {
      previewError = (previewErr as Error).message.slice(0, 600);
    }

    const summary = `Implementation pushed to PR #${pr.number} on ${branch} (code proposal v${codeChange.version}, ${parsed.files.length} file${
      parsed.files.length === 1 ? "" : "s"
    }). Waiting for PR review and UX testing.`;
    await db.demoBuild.update({
      where: { id: build.id },
      data: {
        status: "pushed",
        codeVersion: codeChange.version,
        commitSha,
        branch,
        prUrl: pr.url,
        prNumber: pr.number,
        previewUrl,
        summary,
        filesJson: JSON.stringify(parsed.files.map((file) => file.path)),
        error: previewError ? `PR opened, but the feature preview failed: ${previewError}` : null,
        finishedAt: new Date(),
      },
    });
    await log(
      `Opened PR #${pr.number} from ${branch}${previewUrl ? `; feature preview ready at ${previewUrl}` : previewError ? `; preview unavailable: ${previewError}` : " (preview pending)"}.`,
      previewError ? "warn" : "info",
      { branch, commitSha, prUrl: pr.url, prNumber: pr.number, files: parsed.files.map((f) => f.path) }
    );
    return JSON.stringify({ branch, commitSha, prUrl: pr.url, prNumber: pr.number, previewUrl });
  } catch (err) {
    const message = (err as Error).message.slice(0, 800);
    await db.demoBuild.update({
      where: { id: build.id },
      data: {
        status: "error",
        summary: "Implementation failed.",
        error: message,
        finishedAt: new Date(),
      },
    });
    await log(`Implementation failed: ${message}`, "error");
    return "error";
  }
}
