import { db } from "./db";
import { getCompanyGithubToken } from "./github-token";
import {
  createRailwayBranchPreview,
  deleteRailwayPreviewEnvironment,
  deleteTemporaryBranch,
  deployBranchPreviewFromFiles,
  ensureRailwayPreviewConfig,
  type PreviewFile,
} from "./railway-preview";

/**
 * Persistent preview environments.
 *
 * - `baseline` is created from the synced repository commit and is the live
 *   test/demo copy of the app used by Design and browser checks.
 * - `feature` is a playground created from the proposed full-file code change
 *   for one request. It stays alive for traversal and before/after screenshots
 *   until the request is rejected/deleted or the workspace is unsynced.
 *
 * Railway environments are cloned from the workspace's production environment
 * via railway-preview.ts. If Railway is not configured, functions return a
 * clear error and callers fall back to the existing live app capture.
 */

export type PreviewEnvironmentRecord = Awaited<
  ReturnType<typeof db.previewEnvironment.findFirstOrThrow>
>;

function safeName(prefix: string, suffix: string): string {
  const clean = suffix
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const head = `${prefix}-`;
  const maxLength = 32;
  const room = Math.max(1, maxLength - head.length);
  // Keep the tail (the unique timestamp / request suffix) when the workspace
  // slug is long, otherwise truncating the end makes every rebuild collide.
  const tail = clean.length <= room ? clean : clean.slice(-room).replace(/^-+/, "");
  return `${head}${tail}`.replace(/-+/g, "-").replace(/-+$/g, "").slice(0, maxLength);
}

export async function activeBaselineEnvironment(companyId: string, repoFullName?: string | null) {
  return db.previewEnvironment.findFirst({
    where: {
      companyId,
      kind: "baseline",
      status: "ready",
      ...(repoFullName ? { repoFullName } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function activeFeatureEnvironment(requestId: string, companyId?: string) {
  return db.previewEnvironment.findFirst({
    where: {
      requestId,
      kind: "feature",
      status: { in: ["ready", "provisioning"] },
      ...(companyId ? { companyId } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function ensureBaselineEnvironment(
  companyId: string,
  args: { repo: string; branch: string; sha: string }
) {
  if (!args.repo || !args.sha) {
    throw new Error("The repository commit is not available for a baseline environment.");
  }
  // Reuse the existing baseline if it already points at the same commit.
  const existing = await db.previewEnvironment.findFirst({
    where: {
      companyId,
      kind: "baseline",
      status: "ready",
      repoFullName: args.repo,
      commitSha: args.sha,
    },
    orderBy: { createdAt: "desc" },
  });
  if (existing?.url) return existing;

  const config = await ensureRailwayPreviewConfig(companyId);
  const row = await db.previewEnvironment.create({
    data: {
      companyId,
      kind: "baseline",
      repoFullName: args.repo,
      branch: args.branch || "main",
      commitSha: args.sha,
      status: "provisioning",
      summary: "Creating baseline test environment from the synced commit…",
    },
  });
  if (!config.configured) {
    const message = config.reason || "Railway preview environment is not configured for this workspace.";
    await db.previewEnvironment.update({
      where: { id: row.id },
      data: { status: "error", error: message, summary: "Baseline preview environment unavailable." },
    });
    throw new Error(message);
  }
  try {
    const company = await db.company.findUnique({
      where: { id: companyId },
      select: { slug: true },
    });
    const stamp = Date.now().toString(36).slice(-4);
    const environmentName = safeName("baseline", `${company?.slug ?? "workspace"}-${stamp}`);
    const preview = await createRailwayBranchPreview({
      companyId,
      repo: args.repo,
      branch: args.branch || "main",
      commitSha: args.sha,
      environmentName,
    });
    const ready = await db.previewEnvironment.update({
      where: { id: row.id },
      data: {
        status: "ready",
        url: preview.url,
        railwayEnvironmentId: preview.environmentId,
        summary: `Baseline test environment running at ${args.sha.slice(0, 7)}.`,
        error: null,
      },
    });
    // Retire older baseline environments from previous commits.
    const previous = await db.previewEnvironment.findMany({
      where: {
        companyId,
        kind: "baseline",
        status: "ready",
        id: { not: row.id },
      },
      select: { id: true, railwayEnvironmentId: true },
    });
    for (const old of previous) {
      await deleteRailwayPreviewEnvironment(companyId, old.railwayEnvironmentId);
      await db.previewEnvironment
        .update({
          where: { id: old.id },
          data: { status: "deleted", url: "", summary: "Replaced by a newer baseline sync." },
        })
        .catch(() => null);
    }
    return ready;
  } catch (error) {
    const message = (error as Error).message.slice(0, 12000);
    await db.previewEnvironment.update({
      where: { id: row.id },
      data: { status: "error", error: message, summary: "Baseline preview environment failed." },
    });
    throw error;
  }
}

export async function ensureFeatureEnvironment(args: {
  companyId: string;
  requestId: string;
  repo: string;
  baseSha: string;
  githubToken: string;
  files: PreviewFile[];
  title: string;
  environmentName?: string;
}) {
  if (!args.repo || !args.baseSha) {
    throw new Error("The baseline commit is not available for the Feature version.");
  }
  if (args.files.length === 0) {
    throw new Error("The proposed code change has no complete files to deploy to a playground.");
  }
  const existing = await activeFeatureEnvironment(args.requestId, args.companyId);
  if (existing?.status === "ready" && existing.url) return existing;

  const row = await db.previewEnvironment.create({
    data: {
      companyId: args.companyId,
      requestId: args.requestId,
      kind: "feature",
      repoFullName: args.repo,
      commitSha: args.baseSha,
      status: "provisioning",
      summary: "Building the Feature version from the proposed code change…",
    },
  });
  try {
    const stamp = Date.now().toString(36).slice(-4);
    const environmentName =
      args.environmentName || safeName("feature", `${args.requestId.slice(-6)}-${stamp}`);
    const preview = await deployBranchPreviewFromFiles({
      companyId: args.companyId,
      requestId: args.requestId,
      repo: args.repo,
      baseSha: args.baseSha,
      githubToken: args.githubToken,
      files: args.files,
      message: `Feature version: ${args.title}`,
      environmentName,
    });
    return db.previewEnvironment.update({
      where: { id: row.id },
      data: {
        status: "ready",
        url: preview.url,
        branch: preview.branch,
        commitSha: preview.commitSha,
        railwayEnvironmentId: preview.environmentId,
        summary: `Feature version running at ${preview.commitSha.slice(0, 7)} (${args.files.length} proposed file${args.files.length === 1 ? "" : "s"}).`,
        error: null,
      },
    });
  } catch (error) {
    const message = (error as Error).message.slice(0, 12000);
    await db.previewEnvironment.update({
      where: { id: row.id },
      data: { status: "error", error: message, summary: "Feature version could not be created." },
    });
    throw error;
  }
}

export async function cleanupRequestPreviewEnvironments(
  companyId: string,
  requestId: string
): Promise<void> {
  const rows = await db.previewEnvironment.findMany({
    where: {
      companyId,
      requestId,
      status: { notIn: ["deleted", "expired"] },
    },
  });
  if (rows.length === 0) return;
  const token = await getCompanyGithubToken(companyId).catch(() => null);
  for (const row of rows) {
    if (row.railwayEnvironmentId) {
      await deleteRailwayPreviewEnvironment(companyId, row.railwayEnvironmentId);
    }
    if (token && row.branch.startsWith("mylittleba/preview-")) {
      await deleteTemporaryBranch(token, row.repoFullName, row.branch);
    }
    await db.previewEnvironment
      .update({
        where: { id: row.id },
        data: { status: "deleted", url: "", summary: "Preview environment cleaned up." },
      })
      .catch(() => null);
  }
}

export async function cleanupCompanyPreviewEnvironments(companyId: string): Promise<void> {
  const rows = await db.previewEnvironment.findMany({
    where: {
      companyId,
      status: { notIn: ["deleted", "expired"] },
    },
  });
  if (rows.length === 0) return;
  const token = await getCompanyGithubToken(companyId).catch(() => null);
  for (const row of rows) {
    if (row.railwayEnvironmentId) {
      await deleteRailwayPreviewEnvironment(companyId, row.railwayEnvironmentId);
    }
    if (token && row.branch.startsWith("mylittleba/preview-")) {
      await deleteTemporaryBranch(token, row.repoFullName, row.branch);
    }
  }
  await db.previewEnvironment
    .updateMany({
      where: { id: { in: rows.map((row) => row.id) } },
      data: { status: "deleted", url: "", summary: "Preview environment cleaned up." },
    })
    .catch(() => null);
}
