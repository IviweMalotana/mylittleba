import { db } from "../db";
import { decryptSecret } from "../crypto";
import { getCompanyGithubToken } from "../github-token";
import {
  parseMethodologySelection,
  resolveMethodology,
} from "../methodology/catalog";
import { parseWritingStyle, resolveWritingStyle } from "../writing-style";
import type { Request } from "@prisma/client";
import type { RequestStatus } from "../domain";
import type { AgentContext } from "./types";
import { APP_NAME } from "../brand";
import { commitFiles, getBranchSha, type GhClient } from "../github";
import { syncRequirementIndex } from "../requirements/store";
import { runUxCheck } from "./uxCheck";
import { runBrd } from "./brd";
import { runImpactAnalysis, saveImpact, loadImpactDrafts, draftToFile } from "./impact";
import { checkUiConformance, formatConformanceWarnings } from "./uiFixer";
import { runPlanner } from "./planner";
import { runTicketCreation } from "./tickets";
import {
  deliveryNotesFromTasks,
  runDeliveryTeam,
  runProductDecision,
  teamGateStatus,
} from "./deliveryTeam";
import { runBuilder } from "./builder";
import { diagramNotes, runDiagramSuite } from "./diagrams";
import { runPrototype } from "./prototype";
import { generateFeatureChanges } from "../feature-changes";
import { generateBaOutputs } from "../ba-autogen";
import { runStories } from "./stories";
import { waitForBranchChecks } from "./ci";
import { runAcceptance, runBugFix, runRegression } from "./tester";
import { resolveTestTarget } from "./preview";
import { runPr } from "./pr";
import type { BrdResult, PlanResult, VerificationResult } from "./types";

/**
 * The pipeline runs in two halves with a human-approval gate between them:
 *
 *   Phase 1 (runToApproval):  INTAKE â†’ UX_CHECK â†’ BRD_DRAFTING â†’ AWAITING_APPROVAL
 *   [human accepts / alters the BRD]
 *   Phase 2 (runAfterApproval): PLANNING â†’ TEAM_PLANNING â†’ AWAITING_TEAM_VALIDATION
 *   [human validates the eight specialist handoffs + a NOW product decision]
 *   â†’ BUILDING â†’ TESTING â†’ PR_CREATED â†’ DONE
 *
 * Stages are awaited sequentially and each persists its artifact + an audit
 * event. Any thrown error moves the request to FAILED and is recorded.
 */

export async function buildContext(request: Request): Promise<AgentContext> {
  const company = await db.company.findUnique({
    where: { id: request.companyId },
    select: {
      githubDefaultRepo: true,
      appBaseUrl: true,
      previewUrlTemplate: true,
      githubAccessToken: true,
      // Authenticated browser checks. The password is decrypted here and only
      // handed to the browser via AgentContext; it must never be logged.
      appLoginPath: true,
      appTestEmail: true,
      appTestPasswordCipher: true,
      requireBrowserVerification: true,
      methodologyConfig: true,
      writingStyleConfig: true,
      modelRouting: true,
      repos: { select: { fullName: true } },
    },
  });
  // Target the request's chosen repo if it's still connected, else the default.
  const connected = new Set((company?.repos ?? []).map((r) => r.fullName));
  const repo =
    request.repoFullName && connected.has(request.repoFullName)
      ? request.repoFullName
      : company?.githubDefaultRepo ?? null;
  const { baselinePrompt } = await import("../baseline/context");
  return {
    request,
    repo,
    baseline: await baselinePrompt(request.companyId, request.projectId),
    appBaseUrl: company?.appBaseUrl ?? null,
    previewUrlTemplate: company?.previewUrlTemplate ?? null,
    appLoginPath: company?.appLoginPath ?? null,
    appTestEmail: company?.appTestEmail ?? null,
    appTestPassword: decryptSecret(company?.appTestPasswordCipher),
    requireBrowserVerification: company?.requireBrowserVerification ?? false,
    methodology: resolveMethodology(
      parseMethodologySelection(company?.methodologyConfig)
    ),
    writingStyle: resolveWritingStyle(parseWritingStyle(company?.writingStyleConfig)),
    modelRouting: company?.modelRouting ?? null,
    githubToken: await getCompanyGithubToken(request.companyId),
    log: (message, data) =>
      logEvent(request.id, statusToStage(request.status), message, data),
  };
}

function statusToStage(status: string): string {
  return status.toLowerCase();
}

export async function logEvent(
  requestId: string,
  stage: string,
  message: string,
  data?: unknown,
  level: "info" | "warn" | "error" = "info"
): Promise<void> {
  await db.pipelineEvent.create({
    data: {
      requestId,
      stage,
      level,
      message,
      data: data === undefined ? null : JSON.stringify(data),
    },
  });
}

async function setStatus(requestId: string, status: RequestStatus): Promise<Request> {
  return db.request.update({ where: { id: requestId }, data: { status } });
}

/** Phase 1: intake â†’ UX check â†’ BRD, then pause for human approval. */
export async function runToApproval(requestId: string): Promise<void> {
  let request = await db.request.findUniqueOrThrow({ where: { id: requestId } });

  try {
    // --- UX check ---
    request = await setStatus(requestId, "UX_CHECK");
    let ctx = await buildContext(request);
    await logEvent(requestId, "ux_check", "UX-check agent started.");
    const ux = await runUxCheck(ctx);
    await db.uxCheck.upsert({
      where: { requestId },
      create: {
        requestId,
        classifiedType: ux.classifiedType,
        reproduced: ux.reproduced,
        summary: ux.summary,
        steps: JSON.stringify(ux.steps),
        screenshots: JSON.stringify(ux.screenshots),
      },
      update: {
        classifiedType: ux.classifiedType,
        reproduced: ux.reproduced,
        summary: ux.summary,
        steps: JSON.stringify(ux.steps),
        screenshots: JSON.stringify(ux.screenshots),
      },
    });
    await db.request.update({
      where: { id: requestId },
      data: { type: ux.classifiedType },
    });

    // --- BRD ---
    request = await setStatus(requestId, "BRD_DRAFTING");
    ctx = await buildContext(request);
    await logEvent(requestId, "brd", "BRD agent started.");
    const { getCompanyContext } = await import("../knowledge/context");
    const companyContext = await getCompanyContext(request.companyId);
    const brd = await runBrd(
      ctx,
      ux,
      [companyContext, ctx.baseline].filter(Boolean).join("\n\n")
    );
    await db.brd.upsert({
      where: { requestId },
      create: {
        requestId,
        narrative: brd.narrative,
        gherkin: brd.gherkin,
        acceptanceCriteria: JSON.stringify(brd.acceptanceCriteria),
        devOpsNotes: JSON.stringify(brd.devOpsNotes),
        model: brd.model,
      },
      update: {
        narrative: brd.narrative,
        gherkin: brd.gherkin,
        acceptanceCriteria: JSON.stringify(brd.acceptanceCriteria),
        devOpsNotes: JSON.stringify(brd.devOpsNotes),
        model: brd.model,
        version: { increment: 1 },
      },
    });

    // --- Impact analysis (best-effort; never blocks the approval gate) ---
    await logEvent(requestId, "impact", "Analyzing impact on the requirements corpus.");
    try {
      const impact = await runImpactAnalysis(ctx, brd);
      if (impact) await saveImpact(requestId, impact);
    } catch (err) {
      await logEvent(
        requestId,
        "impact",
        `Impact analysis skipped: ${(err as Error).message}`,
        undefined,
        "warn"
      );
    }

    await setStatus(requestId, "AWAITING_APPROVAL");
    // Generate the design proposal from this request on top of the current code
    // truth. It runs separately so approval is never blocked by design.
    const { enqueueDesignProposal } = await import("../queue");
    await enqueueDesignProposal(requestId).catch((err) => {
      console.warn(`[design] proposal enqueue failed for ${requestId}:`, err);
    });
    await logEvent(requestId, "approval", "BRD ready â€” awaiting human decision.");
  } catch (err) {
    await failRequest(requestId, err);
  }
}

/** Phase 2: after approval â†’ plan â†’ team sprint â†’ BA validation â†’ build â†’ test â†’ PR. */
/**
 * One-shot proposal path used by the "Add feature" chat: draft the BRD, accept
 * it on the requester's behalf, then run the planning/change-bundle stages so
 * the request page can show a proposed code/design/UML change list without
 * making the user walk through discovery and approval screens.
 */
export async function runProposal(requestId: string): Promise<void> {
  let request = await db.request.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      status: true,
      createdById: true,
      brd: { select: { id: true } },
    },
  });
  if (!request) return;

  const earlier = [
    "INTAKE",
    "DISCOVERY",
    "QUESTIONS",
    "UX_CHECK",
    "BRD_DRAFTING",
  ];
  if (earlier.includes(request.status) || (request.status === "AWAITING_APPROVAL" && !request.brd)) {
    await db.request.update({
      where: { id: requestId },
      data: { discoveryState: "confirmed" },
    });
    await runToApproval(requestId);
  }

  request = await db.request.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      status: true,
      createdById: true,
      brd: { select: { id: true } },
    },
  });
  if (!request || !request.brd) return;
  if (request.status === "FAILED" || request.status === "REJECTED") return;

  if (request.status === "AWAITING_APPROVAL") {
    const accepted = await db.approval.findFirst({
      where: { requestId, decision: "ACCEPTED" },
      select: { id: true },
    });
    if (!accepted) {
      await db.approval.create({
        data: {
          requestId,
          userId: request.createdById,
          decision: "ACCEPTED",
          note: "Auto-accepted so the proposed changes can be generated.",
        },
      });
      await logEvent(
        requestId,
        "approval",
        "BRD accepted automatically to generate the proposed changes."
      );
    }
    await runAfterApproval(requestId, { lean: true });
    return;
  }

  if (request.status === "PLANNING" || request.status === "TEAM_PLANNING") {
    await runAfterApproval(requestId, { lean: true });
  }
}

/** Generate one request output on demand (after the code proposal exists). */
export async function runGenerateKind(requestId: string, kind: string): Promise<void> {
  const request = await db.request.findUnique({
    where: { id: requestId },
    include: { brd: true, plan: true, stories: true, diagrams: true },
  });
  if (!request || !request.brd || !request.plan) return;
  const brd = {
    narrative: request.brd.narrative,
    gherkin: request.brd.gherkin,
    acceptanceCriteria: JSON.parse(request.brd.acceptanceCriteria) as string[],
    devOpsNotes: JSON.parse(request.brd.devOpsNotes) as string[],
    model: request.brd.model,
  };
  const plan = {
    summary: request.plan.summary,
    steps: JSON.parse(request.plan.steps) as string[],
    files: JSON.parse(request.plan.files) as string[],
  };
  const ctx = await buildContext(request);
  if ((kind === "stories" || kind === "tests") && request.stories.length === 0) {
    try {
      await runStories(ctx, plan, brd);
    } catch (err) {
      await logEvent(requestId, "stories", `Stories failed: ${(err as Error).message}`, undefined, "warn");
    }
  }
  if (kind === "uml" && request.diagrams.length === 0) {
    try {
      await runDiagramSuite(ctx, plan, brd, { lean: true });
    } catch (err) {
      await logEvent(requestId, "diagrams", `Diagram suite failed: ${(err as Error).message}`, undefined, "warn");
    }
  }
  if (kind === "design" || kind === "demo") {
    await generateFeatureChanges(request.companyId, requestId, { kinds: ["design", "demo"] });
    return;
  }
  if (["code", "uml", "stories", "tests", "release", "bugs"].includes(kind)) {
    await generateFeatureChanges(request.companyId, requestId, {
      kinds: [kind as "code" | "uml" | "stories" | "tests" | "release" | "bugs"],
      allowCodeWithoutStories: true,
    });
  }
}

export async function runAfterApproval(
  requestId: string,
  options: { lean?: boolean } = {}
): Promise<void> {
  let request = await db.request.findUniqueOrThrow({ where: { id: requestId } });
  const brdRow = await db.brd.findUnique({ where: { requestId } });
  if (!brdRow) throw new Error("Cannot run build phase before a BRD exists");
  const brd = {
    narrative: brdRow.narrative,
    gherkin: brdRow.gherkin,
    acceptanceCriteria: JSON.parse(brdRow.acceptanceCriteria) as string[],
    devOpsNotes: JSON.parse(brdRow.devOpsNotes) as string[],
    model: brdRow.model,
  };

  try {
    // --- Planner: reuse the existing plan. Only draft one when none exists, so
    //     resuming after team validation does not re-plan the same work. ---
    request = await setStatus(requestId, "PLANNING");
    let ctx = await buildContext(request);
    const existingPlanRow = await db.plan.findUnique({ where: { requestId } });
    let plan: PlanResult;
    if (existingPlanRow) {
      plan = {
        summary: existingPlanRow.summary,
        steps: JSON.parse(existingPlanRow.steps) as string[],
        files: JSON.parse(existingPlanRow.files) as string[],
      };
      await logEvent(requestId, "planner", "Reusing the existing implementation plan.");
    } else {
      await logEvent(requestId, "planner", "Planner agent started.");
      plan = await runPlanner(ctx, brd);
      await db.plan.upsert({
        where: { requestId },
        create: {
          requestId,
          summary: plan.summary,
          steps: JSON.stringify(plan.steps),
          files: JSON.stringify(plan.files),
        },
        update: {
          summary: plan.summary,
          steps: JSON.stringify(plan.steps),
          files: JSON.stringify(plan.files),
        },
      });
    }

    // Non-lean (full delivery pipeline) generates the first bundle while the
    // team drafts. Lean mode generates only the code proposal on demand below.
    if (!options.lean) {
      try {
        await generateFeatureChanges(request.companyId, requestId);
        await logEvent(
          requestId,
          "changes",
          "Initial proposed changes generated from the baseline snapshots."
        );
      } catch (err) {
        await logEvent(
          requestId,
          "changes",
          `Initial proposed changes could not be generated: ${(err as Error).message}`,
          undefined,
          "warn"
        );
      }
    }

    // --- Delivery-team gate. After approval MyLittleBA runs the product owner and
    //     the eight specialists, then stops: no code is written until the BA
    //     has validated every handoff and accepted a NOW product decision. ---
    const teamTasks = await db.deliveryTask.findMany({
      where: { requestId },
      orderBy: { sortOrder: "asc" },
    });

    if (teamTasks.length === 0) {
      request = await setStatus(requestId, "TEAM_PLANNING");
      ctx = await buildContext(request);

      if (options.lean) {
        // Auto-proposal pipeline: code resolves the change targets, then every
        // downstream output is generated from that same change automatically.
        try {
          await generateFeatureChanges(request.companyId, requestId, {
            kinds: ["code"],
            allowCodeWithoutStories: true,
          });
          await logEvent(requestId, "changes", "Code change proposal generated. Generating the rest of the change outputs.");
        } catch (err) {
          await logEvent(requestId, "changes", `Code change output could not be generated: ${(err as Error).message}`, undefined, "warn");
        }
        for (const kind of ["stories", "uml", "design", "tests", "release", "bugs"]) {
          try {
            await logEvent(requestId, "changes", `Generating ${kind} output from the code change.`);
            await runGenerateKind(requestId, kind);
          } catch (err) {
            await logEvent(
              requestId,
              "changes",
              `${kind} output could not be generated: ${(err as Error).message}`,
              undefined,
              "warn"
            );
          }
        }
        try {
          await logEvent(requestId, "changes", "Generating business case, UAT pack, change & adoption pack and BA plan.");
          const ba = await generateBaOutputs(requestId, request.companyId);
          await logEvent(
            requestId,
            "changes",
            `BA outputs ready: ${ba.generated.length} generated${ba.skipped.length ? `, ${ba.skipped.length} kept existing` : ""}.`
          );
        } catch (err) {
          await logEvent(
            requestId,
            "changes",
            `BA outputs could not be generated: ${(err as Error).message}`,
            undefined,
            "warn"
          );
        }
        await setStatus(requestId, "AWAITING_TEAM_VALIDATION");
        return;
      }

      // Jira tickets are filed on the first team-planning run only. This block
      // returns to the BA, so a later resume never re-files them. The ticket
      // agent is additionally idempotent per DeliveryTicket kind.
      try {
        await logEvent(requestId, "tickets", "Filing delivery tickets in Jira.");
        const outcomes = await runTicketCreation(ctx, brd, plan);
        if (outcomes.length > 0) {
          const created = outcomes.filter((o) => o.status === "created").length;
          await logEvent(requestId, "tickets", `Filed ${created}/${outcomes.length} delivery ticket(s).`);
        }
      } catch (err) {
        await logEvent(
          requestId,
          "tickets",
          `Delivery-ticket creation skipped: ${(err as Error).message}`,
          undefined,
          "warn"
        );
      }

      await logEvent(
        requestId,
        "team",
        "Product owner triage and specialist drafting started."
      );
      const tasks = await runDeliveryTeam(ctx, plan, brd);
      const diagrams = await runDiagramSuite(ctx, plan, brd);
      await runPrototype(ctx, plan, brd);
      await runStories(ctx, plan, brd);
      try {
        await generateFeatureChanges(request.companyId, requestId);
        await logEvent(
          requestId,
          "changes",
          "Feature change outputs and demo generated from the baseline snapshots."
        );
      } catch (err) {
        await logEvent(
          requestId,
          "changes",
          `Feature change outputs could not be generated: ${(err as Error).message}`,
          undefined,
          "warn"
        );
      }
      await setStatus(requestId, "AWAITING_TEAM_VALIDATION");
      await logEvent(
        requestId,
        "team",
        `${tasks.length} specialist handoff(s) and ${diagrams.length} diagram(s) ready â€” waiting for the BA to validate the team before the build.`,
        { roles: tasks.map((t) => t.role) }
      );
      return;
    }

    // Resuming with existing handoffs: validate the gate before building.
    request = await setStatus(requestId, "TEAM_PLANNING");
    ctx = await buildContext(request);
    let decision = await db.productDecision.findUnique({ where: { requestId } });
    if (!decision) {
      // A resumed request must never deadlock on a missing triage row.
      await runProductDecision(ctx, plan, brd);
      decision = await db.productDecision.findUnique({ where: { requestId } });
    }
    const gate = teamGateStatus(teamTasks, decision);

    // Missing tasks (a schema upgrade, legacy rows) and tasks sent back with a
    // change request are re-drafted here, then the request pauses for the BA
    // again. Everything already validated is kept.
    const changed = teamTasks.filter((task) => task.status === "changes");
    if (gate.missingKeys.length > 0 || changed.length > 0) {
      await logEvent(
        requestId,
        "team",
        gate.missingKeys.length > 0
          ? `${gate.missingKeys.length} sprint task(s) still need drafting â€” re-running the delivery team.`
          : `Re-drafting ${changed.length} handoff(s) after a BA change request.`,
        { missingKeys: gate.missingKeys, redoKeys: changed.map((task) => task.key) }
      );
      const tasks = await runDeliveryTeam(ctx, plan, brd, {
        redoKeys: changed.map((task) => task.key),
      });
      const diagrams = await runDiagramSuite(ctx, plan, brd);
      await runPrototype(ctx, plan, brd);
      await runStories(ctx, plan, brd);
      try {
        await generateFeatureChanges(request.companyId, requestId);
        await logEvent(
          requestId,
          "changes",
          "Feature change outputs and demo generated from the baseline snapshots."
        );
      } catch (err) {
        await logEvent(
          requestId,
          "changes",
          `Feature change outputs could not be generated: ${(err as Error).message}`,
          undefined,
          "warn"
        );
      }
      await setStatus(requestId, "AWAITING_TEAM_VALIDATION");
      await logEvent(
        requestId,
        "team",
        `${tasks.length} specialist handoff(s) and ${diagrams.length} diagram(s) ready â€” waiting for the BA to validate them before the build.`
      );
      return;
    }

    if (!gate.ready) {
      await setStatus(requestId, "AWAITING_TEAM_VALIDATION");
      await logEvent(requestId, "team", `${gate.reason} The build is blocked until then.`, {
        missingKeys: gate.missingKeys,
        unvalidatedKeys: gate.unvalidatedKeys,
      });
      return;
    }

    // Diagrams belong to the brief; regenerate a missing suite before building.
    let diagrams = await db.diagram.findMany({
      where: { requestId },
      orderBy: { kind: "asc" },
    });
    if (diagrams.length === 0) {
      diagrams = await runDiagramSuite(ctx, plan, brd);
    }
    const prototype = await db.prototype.findUnique({ where: { requestId } });
    if (!prototype) await runPrototype(ctx, plan, brd);
    const storyCount = await db.story.count({ where: { requestId } });
    if (storyCount === 0) await runStories(ctx, plan, brd);

    const deliveryNotes = deliveryNotesFromTasks(teamTasks);
    ctx.diagramNotes = diagramNotes(diagrams);
    ctx.deliveryNotes = deliveryNotes;
    await setStatus(requestId, "READY_FOR_DEV");
    await logEvent(
      requestId,
      "team",
      "Development-ready. Stories, diagrams, prototype, handoffs and QA rules are prepared. No code was written and no branch was pushed.",
      { tasks: teamTasks.map((task) => task.key || task.role) }
    );
    return;
  } catch (err) {
    await failRequest(requestId, err);
  }
}

/**
 * Materialize the request's approved requirement drafts as `.feature` files and
 * commit them onto the build branch, then re-sync the index from that branch so
 * search/impact see the updated corpus. Best-effort â€” a failure here logs but
 * doesn't sink the pipeline (the code change still ships).
 */
async function commitRequirementDrafts(
  request: Request,
  ctx: AgentContext,
  branch: string
): Promise<void> {
  try {
    const drafts = await loadImpactDrafts(request.id);
    if (drafts.length === 0) return;
    const client: GhClient = { token: ctx.githubToken!, repo: ctx.repo! };
    const head = await getBranchSha(client, branch);
    if (!head) return;

    const files = drafts.map(draftToFile);
    await commitFiles(client, {
      branch,
      baseSha: head,
      message: `${APP_NAME}: update requirements corpus (${files.length} feature file(s))`,
      files,
    });
    await logEvent(
      request.id,
      "requirements",
      `Committed ${files.length} requirement change(s) to ${branch}.`,
      { files: files.map((f) => f.path) }
    );

    try {
      await syncRequirementIndex({
        companyId: request.companyId,
        repo: ctx.repo!,
        client,
        ref: branch,
      });
    } catch {
      // index re-sync is non-critical here; it also runs on corpus reseed
    }
  } catch (err) {
    await logEvent(
      request.id,
      "requirements",
      `Could not commit requirement changes: ${(err as Error).message}`,
      undefined,
      "warn"
    );
  }
}

async function persistCheck(requestId: string, r: VerificationResult): Promise<void> {
  const data = {
    passed: r.passed,
    summary: r.summary,
    output: JSON.stringify(r.output),
    screenshots: JSON.stringify(r.screenshots),
  };
  await db.verificationCheck.upsert({
    where: { requestId_kind: { requestId, kind: r.kind } },
    create: { requestId, kind: r.kind, ...data },
    update: data,
  });
  await logEvent(requestId, r.kind, r.summary, { passed: r.passed }, r.passed ? "info" : "warn");
}

async function stopFailed(requestId: string, stage: string, summary: string): Promise<void> {
  await setStatus(requestId, "FAILED");
  await logEvent(requestId, stage, `${summary} Stopping before PR.`, undefined, "error");
}

async function failRequest(requestId: string, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  await db.request.update({ where: { id: requestId }, data: { status: "FAILED" } });
  await logEvent(requestId, "pipeline", `Stage failed: ${message}`, undefined, "error");
}
