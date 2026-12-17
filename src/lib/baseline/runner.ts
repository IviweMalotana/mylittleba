import { db } from "../db";
import { getCompanyGithubToken } from "../github-token";
import { scanRepoBaseline } from "../knowledge/scanner";
import { extractDesignSystem } from "../agents/design";
import { seedRequirementsForCompany } from "../requirements/seed";
import { getFile } from "../github";
import { learnJira, type JiraLanguageProfile } from "./jira";
import { learnFigma, type FigmaProfile } from "./figma";
import { learnRequirementsStyle, type RequirementsStyleProfile } from "./style";

/**
 * The repository/project baseline: one run that reads the existing product and
 * records what later agents need so they don't start bare.
 *
 * Steps are persisted as JSON after each transition, which is what the
 * onboarding screen polls. A failed step does not throw away the others; the
 * run ends with the steps that worked and a clear reason for the rest.
 */

export type BaselineStepStatus =
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "skipped";

export interface BaselineStep {
  key: string;
  label: string;
  status: BaselineStepStatus;
  message?: string;
  startedAt?: string;
  finishedAt?: string;
}

export const BASELINE_STEPS: Array<{ key: string; label: string }> = [
  { key: "scan", label: "Reading the repository" },
  { key: "design", label: "Learning the design system from code" },
  { key: "figma", label: "Reading the Figma file" },
  { key: "requirements", label: "Reading the requirements corpus" },
  { key: "jira", label: "Learning your Jira language" },
  { key: "style", label: "Recording your house style" },
  { key: "summary", label: "Writing the baseline profile" },
];

export function initialSteps(): BaselineStep[] {
  return BASELINE_STEPS.map((step) => ({
    key: step.key,
    label: step.label,
    status: "pending",
  }));
}

export interface BaselineOptions {
  repo: string;
  jiraProjectKey?: string | null;
  projectId?: string | null;
}

/** Create a run and queue it. The worker reports progress into `stepsJson`. */
export async function startBaseline(
  companyId: string,
  options: BaselineOptions
) {
  const active = await db.baselineRun.findFirst({
    where: {
      companyId,
      projectId: options.projectId ?? null,
      status: { in: ["queued", "running"] },
    },
    orderBy: { createdAt: "desc" },
  });
  if (active) return active;

  let repo = options.repo;
  let jiraProjectKey = options.jiraProjectKey ?? null;
  if (options.projectId) {
    const project = await db.project.findUnique({
      where: { id: options.projectId },
      select: { repoFullName: true, jiraProjectKey: true },
    });
    if (project?.repoFullName) repo = project.repoFullName;
    if (project?.jiraProjectKey) jiraProjectKey = project.jiraProjectKey;
  }

  const run = await db.baselineRun.create({
    data: {
      companyId,
      projectId: options.projectId ?? null,
      repoFullName: repo,
      jiraProjectKey,
      stepsJson: JSON.stringify(initialSteps()),
      status: "queued",
    },
  });
  await db.job.create({
    data: {
      kind: "baseline",
      companyId,
      payload: JSON.stringify({ runId: run.id }),
    },
  });
  // Dynamic import avoids a queue -> baseline -> queue module cycle.
  const { ensureWorker } = await import("../queue");
  ensureWorker();
  return run;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface BaselineProfileShape {
  projectId: string | null;
  repoFullName: string;
  jiraProjectKey: string | null;
  designSystem: Record<string, unknown>;
  requirementsStyle: RequirementsStyleProfile | Record<string, never>;
  jiraLanguage: JiraLanguageProfile | Record<string, never>;
  figma: FigmaProfile | Record<string, never>;
  systemMap: Record<string, unknown>;
  summary: string;
  updatedAt: string | null;
}

function profileShape(profile: {
  projectId: string | null;
  repoFullName: string;
  jiraProjectKey: string | null;
  designSystemJson: string;
  requirementsStyleJson: string;
  jiraLanguageJson: string;
  figmaJson: string;
  systemMapJson: string;
  summary: string;
  updatedAt: Date;
}): BaselineProfileShape {
  return {
    projectId: profile.projectId,
    repoFullName: profile.repoFullName,
    jiraProjectKey: profile.jiraProjectKey,
    designSystem: parseJson(profile.designSystemJson, {}),
    requirementsStyle: parseJson(profile.requirementsStyleJson, {}),
    jiraLanguage: parseJson(profile.jiraLanguageJson, {}),
    figma: parseJson(profile.figmaJson, {}),
    systemMap: parseJson(profile.systemMapJson, {}),
    summary: profile.summary,
    updatedAt: profile.updatedAt.toISOString(),
  };
}

export async function readBaselineProfile(
  companyId: string,
  projectId?: string | null
): Promise<BaselineProfileShape | null> {
  const profile = await db.baselineProfile.findFirst({
    where: { companyId, projectId: projectId ?? null },
  });
  return profile ? profileShape(profile) : null;
}

/**
 * Layered profile: company defaults first, project overrides second. Used by
 * every prompt so a product can override the shared defaults without copying
 * the whole profile.
 */
export async function resolveBaselineProfile(
  companyId: string,
  projectId?: string | null
): Promise<BaselineProfileShape | null> {
  const [company, project] = await Promise.all([
    readBaselineProfile(companyId, null),
    projectId ? readBaselineProfile(companyId, projectId) : Promise.resolve(null),
  ]);
  if (!company && !project) return null;
  const base = company ?? project!;
  const override = project;
  const merge = (key: "designSystem" | "figma" | "systemMap") => ({
    ...(base[key] ?? {}),
    ...(override?.[key] ?? {}),
  });
  return {
    projectId: projectId ?? null,
    repoFullName: override?.repoFullName || base.repoFullName,
    jiraProjectKey: override?.jiraProjectKey || base.jiraProjectKey,
    designSystem: merge("designSystem"),
    requirementsStyle:
      (override?.requirementsStyle as RequirementsStyleProfile) ||
      (base.requirementsStyle as RequirementsStyleProfile),
    jiraLanguage:
      (override?.jiraLanguage as JiraLanguageProfile) ||
      (base.jiraLanguage as JiraLanguageProfile),
    figma: merge("figma") as FigmaProfile,
    systemMap: merge("systemMap"),
    summary: [base.summary, override?.summary].filter(Boolean).join(" "),
    updatedAt: override?.updatedAt ?? base.updatedAt,
  };
}

export async function latestBaseline(
  companyId: string,
  projectId?: string | null
) {
  const run = await db.baselineRun.findFirst({
    where:
      projectId === undefined
        ? { companyId }
        : { companyId, projectId: projectId ?? null },
    orderBy: { createdAt: "desc" },
  });
  if (!run) return null;
  return {
    id: run.id,
    status: run.status,
    projectId: run.projectId,
    repoFullName: run.repoFullName,
    jiraProjectKey: run.jiraProjectKey,
    currentStep: run.currentStep,
    progress: run.progress,
    steps: parseJson<BaselineStep[]>(run.stepsJson, []),
    error: run.error,
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    createdAt: run.createdAt.toISOString(),
  };
}

export async function runBaselineJob(payload: string): Promise<string> {
  const { runId } = parseJson<{ runId?: string }>(payload, {});
  if (!runId) throw new Error("baseline job has no run id");

  const run = await db.baselineRun.findUnique({ where: { id: runId } });
  if (!run) throw new Error("baseline run not found");

  const steps = parseJson<BaselineStep[]>(run.stepsJson, initialSteps());
  const startedAt = new Date();
  await db.baselineRun.update({
    where: { id: run.id },
    data: {
      status: "running",
      startedAt,
      currentStep: null,
      error: null,
      stepsJson: JSON.stringify(steps),
    },
  });

  const company = await db.company.findUnique({
    where: { id: run.companyId },
    select: {
      githubConnected: true,
      githubAccessToken: true,
      githubDefaultRepo: true,
    },
  });
  const token = await getCompanyGithubToken(run.companyId);
  const repoFromRun =
    run.repoFullName || (run.projectId ? "" : company?.githubDefaultRepo) || "";
  // A company-level run has no projectId. Resolve the project that owns this
  // repository so its Jira key and Figma overrides still apply.
  const project = run.projectId
    ? await db.project.findUnique({
        where: { id: run.projectId },
        select: {
          repoFullName: true,
          jiraProjectKey: true,
          figmaFileKey: true,
          figmaPrototypeUrl: true,
        },
      })
    : await db.project.findFirst({
        where: { companyId: run.companyId, repoFullName: run.repoFullName },
        select: {
          repoFullName: true,
          jiraProjectKey: true,
          figmaFileKey: true,
          figmaPrototypeUrl: true,
        },
      });
  const repo =
    run.repoFullName || project?.repoFullName || company?.githubDefaultRepo || repoFromRun;
  const jiraProjectKey = run.jiraProjectKey ?? project?.jiraProjectKey ?? null;

  const save = async (currentStep: string | null) => {
    const settled = steps.filter(
      (step) => step.status === "done" || step.status === "failed" || step.status === "skipped"
    ).length;
    await db.baselineRun.update({
      where: { id: run.id },
      data: {
        stepsJson: JSON.stringify(steps),
        currentStep,
        progress: Math.round((settled / steps.length) * 100),
      },
    });
  };

  const set = async (
    key: string,
    status: BaselineStepStatus,
    message?: string
  ) => {
    const step = steps.find((item) => item.key === key);
    if (!step) return;
    step.status = status;
    step.message = message;
    if (status === "running") step.startedAt = new Date().toISOString();
    if (status !== "running" && !step.finishedAt) {
      step.finishedAt = new Date().toISOString();
    }
    await save(status === "running" ? key : null);
  };

  if (!company?.githubConnected || !token || !repo) {
    await set("scan", "failed", "Connect GitHub and choose a default repository first.");
    for (const step of steps) {
      if (step.key !== "scan" && step.status === "pending") {
        step.status = "skipped";
        step.message = "Skipped because the repository is not connected.";
        step.finishedAt = new Date().toISOString();
      }
    }
    await save(null);
    await db.baselineRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        error: "Connect GitHub and choose a default repository first.",
        finishedAt: new Date(),
        progress: 100,
        stepsJson: JSON.stringify(steps),
      },
    });
    return JSON.stringify({ runId: run.id, ok: false });
  }

  // Make sure the scanner has a Project row to attach routes and entities to.
  let scanProject = await db.project.findFirst({
    where: { companyId: run.companyId, repoFullName: repo },
    select: { id: true, name: true },
  });
  if (!scanProject) {
    const base =
      (repo.split("/")[1] ?? "project")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "project";
    scanProject = await db.project.create({
      data: {
        companyId: run.companyId,
        name: repo.split("/")[1] ?? repo,
        slug: `${base}-${run.id.slice(0, 6)}`,
        repoFullName: repo,
        jiraProjectKey: run.jiraProjectKey,
      },
      select: { id: true, name: true },
    });
  }

  let systemMap: Awaited<ReturnType<typeof scanRepoBaseline>> | null = null;
  let designSystem: {
    count: number;
    components: string[];
    prUrl: string | null;
    branch: string;
    doc?: string;
  } | null = null;
  let requirementsStyle: RequirementsStyleProfile | null = null;
  let jiraLanguage: JiraLanguageProfile | null = null;
  let figma: FigmaProfile | null = null;
  let requirementsResult: { count: number; categories: Record<string, number>; prUrl: string | null } | null =
    null;

  try {
    await set("scan", "running", "Reading routes, screens, APIs, components and entities…");
    const scanned = await scanRepoBaseline({
      client: { token, repo },
      companyId: run.companyId,
      repoFullName: repo,
    });
    systemMap = scanned;
    await set(
      "scan",
      "done",
      `${scanned.routes} routes · ${scanned.screens} screens · ${scanned.apis} APIs · ${scanned.components} components · ${scanned.entities} entities.`
    );
  } catch (error) {
    await set("scan", "failed", (error as Error).message);
  }

  let designVersionId: string | null = null;
  try {
    const { recordDesignVersion } = await import("../design/graph");
    const recorded = await recordDesignVersion({
      companyId: run.companyId,
      projectId: scanProject.id,
      repo,
    });
    designVersionId = recorded.version.id;

    // Code has advanced: release any approved proposal whose screens now exist.
    if (recorded.graph) {
      const { releaseDesignProposals } = await import("../design/release");
      const release = await releaseDesignProposals({
        companyId: run.companyId,
        projectId: scanProject.id,
        graph: recorded.graph,
        versionId: recorded.version.id,
      });
      if (release.released.length > 0) {
        console.info(
          `[baseline] released ${release.released.length} design proposal(s)`
        );
      }
    }
  } catch (error) {
    // The design graph is a snapshot of the scan; a failure must not lose the
    // scan itself. It will be retried on the next baseline.
    console.warn("[baseline] design version failed:", (error as Error).message);
  }

  try {
    await set("design", "running", "Reading CSS, components and page markup…");
    const design = await extractDesignSystem({
      companyId: run.companyId,
      repo,
      token,
      publish: false,
    });
    designSystem = {
      count: design.count,
      components: design.components,
      prUrl: design.prUrl,
      branch: design.branch,
    };
    try {
      const doc = await getFile(
        { token, repo },
        "design/components.md",
        design.branch
      );
      if (doc) designSystem.doc = doc.contents.slice(0, 8000);
    } catch {
      // The PR is the source of truth; a missing doc must not fail the step.
    }
    await set(
      "design",
      "done",
      `${design.count} component(s) recorded${design.prUrl ? " · design PR opened" : ""}.`
    );
  } catch (error) {
    await set("design", "failed", (error as Error).message);
  }

  try {
    await set("figma", "running", "Reading components, styles, frames and prototype…");
    const profile = await learnFigma(
      run.companyId,
      project?.figmaFileKey ?? null,
      project?.figmaPrototypeUrl ?? null
    );
    figma = profile;
    if (!profile.connected) {
      await set("figma", "skipped", profile.note ?? "Figma is not connected.");
    } else if (profile.note) {
      await set("figma", "skipped", profile.note);
    } else {
      await set(
        "figma",
        "done",
        `${profile.components?.length ?? 0} components · ${
          profile.styles?.length ?? 0
        } styles · ${profile.screens?.length ?? 0} screens${
          profile.prototypeUrl ? " · prototype linked" : ""
        }.`
      );
    }
  } catch (error) {
    await set("figma", "failed", (error as Error).message);
  }

  try {
    await set("requirements", "running", "Reading source and existing Gherkin…");
    const seeded = await seedRequirementsForCompany({
      companyId: run.companyId,
      repo,
      token,
      publish: false,
    });
    requirementsResult = {
      count: seeded.count,
      categories: seeded.categories,
      prUrl: seeded.prUrl,
    };
    await set(
      "requirements",
      "done",
      `${seeded.count} baseline requirement(s)${seeded.prUrl ? " · seed PR opened" : ""}.`
    );
  } catch (error) {
    await set("requirements", "failed", (error as Error).message);
  }

  try {
    await set("jira", "running", "Reading project metadata and recent issues…");
    const jira = await learnJira(run.companyId, jiraProjectKey);
    jiraLanguage = jira;
    if (!jira.connected) {
      await set("jira", "skipped", jira.note ?? "Jira is not connected.");
    } else if (jira.note) {
      await set("jira", "skipped", jira.note);
    } else {
      await set(
        "jira",
        "done",
        `${jira.project?.key ?? "Jira"} · ${jira.issueTypes?.length ?? 0} issue types · ${jira.examples?.length ?? 0} examples read.`
      );
    }
  } catch (error) {
    await set("jira", "failed", (error as Error).message);
  }

  try {
    await set("style", "running", "Reading the existing .feature files…");
    const style = await learnRequirementsStyle({ repo, token });
    requirementsStyle = style;
    if (style.found === 0) {
      await set("style", "skipped", style.note ?? "No requirements corpus found yet.");
    } else {
      await set(
        "style",
        "done",
        `${style.found} feature(s) · ${style.scenarios} scenario(s) · ${style.tags.length} tag pattern(s).`
      );
    }
  } catch (error) {
    await set("style", "failed", (error as Error).message);
  }

  try {
    await set("summary", "running", "Writing the baseline profile…");
    const existing = await db.baselineProfile.findFirst({
      where: { companyId: run.companyId, projectId: run.projectId ?? null },
    });
    const summaryParts = [
      `Baseline for ${repo}.`,
      designVersionId
        ? `Design version ${designVersionId.slice(0, 8)} recorded from the code.`
        : "",
      designSystem?.count ? `${designSystem.count} design components recorded.` : "",
      figma?.components?.length
        ? `Figma ${figma.fileName ?? ""}: ${figma.components.length} components, ${
            figma.styles?.length ?? 0
          } styles, ${figma.screens?.length ?? 0} screens.`
        : "",
      requirementsResult?.count
        ? `${requirementsResult.count} baseline requirements across ${Object.keys(
            requirementsResult.categories
          ).join(", ")}.`
        : "",
      jiraLanguage?.project
        ? `Jira ${jiraLanguage.project.key} read; ${jiraLanguage.examples?.length ?? 0} example issues retained.`
        : "Jira not connected or not readable.",
      systemMap
        ? `${systemMap.routes} routes, ${systemMap.apis} APIs, ${systemMap.entities} entities indexed.`
        : "",
    ].filter(Boolean);

    const data = {
      repoFullName: repo,
      jiraProjectKey,
      designSystemJson: designSystem
        ? JSON.stringify(designSystem)
        : existing?.designSystemJson ?? "{}",
      requirementsStyleJson: requirementsStyle
        ? JSON.stringify(requirementsStyle)
        : existing?.requirementsStyleJson ?? "{}",
      jiraLanguageJson: jiraLanguage
        ? JSON.stringify(jiraLanguage)
        : existing?.jiraLanguageJson ?? "{}",
      figmaJson: figma ? JSON.stringify(figma) : existing?.figmaJson ?? "{}",
      systemMapJson: systemMap
        ? JSON.stringify(systemMap)
        : existing?.systemMapJson ?? "{}",
      summary: summaryParts.join(" "),
    };

    if (existing) {
      await db.baselineProfile.update({ where: { id: existing.id }, data });
    } else {
      await db.baselineProfile.create({
        data: {
          companyId: run.companyId,
          projectId: run.projectId ?? null,
          ...data,
        },
      });
    }
    await set("summary", "done", "Baseline profile saved. Future briefs and stories will use it.");
  } catch (error) {
    await set("summary", "failed", (error as Error).message);
  }

  const failed = steps.filter((step) => step.status === "failed");
  const done = steps.filter((step) => step.status === "done");
  const status = failed.length > 0 && done.length === 0 ? "failed" : "done";

  await db.baselineRun.update({
    where: { id: run.id },
    data: {
      status,
      currentStep: null,
      progress: 100,
      error: failed.length
        ? failed.map((step) => `${step.label}: ${step.message}`).join(" | ").slice(0, 500)
        : null,
      finishedAt: new Date(),
      stepsJson: JSON.stringify(steps),
    },
  });

  return JSON.stringify({
    runId: run.id,
    ok: status === "done",
    failed: failed.map((step) => step.key),
  });
}
