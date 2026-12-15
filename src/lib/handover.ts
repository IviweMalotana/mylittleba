import { db } from "./db";
import { validationEvidenceMarkdown } from "./agents/validation";
import { roleLabel } from "./agents/deliveryTeam";
import {
  buildTraceability,
  parseBusinessCase,
  parseChangePack,
  parseUatPack,
  traceabilityCsv,
  type TraceabilityRun,
  type TraceabilityStory,
} from "./artefacts";

/**
 * Developer handover pack.
 *
 * One ZIP containing the approved spec, code-aware stories, diagrams,
 * prototype, QA rules, Playwright drafts, validation evidence and a manifest.
 * This is the artefact a BA forwards; it is built from the current (possibly
 * edited) versions, with their version numbers recorded in the manifest.
 */

export interface HandoverFile {
  name: string;
  data: string | Buffer;
}

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "item";
}

function parseArray(value: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export async function buildHandover(
  requestId: string,
  companyId: string
): Promise<{ filename: string; files: HandoverFile[] } | null> {
  const request = await db.request.findFirst({
    where: { id: requestId, companyId },
    include: {
      company: { select: { name: true } },
      brd: true,
      plan: true,
      productDecision: true,
      stories: { orderBy: { sortOrder: "asc" } },
      diagrams: { include: { versions: { orderBy: { createdAt: "desc" }, take: 5 } } },
      prototype: true,
      deliveryTasks: { orderBy: { sortOrder: "asc" } },
      approvals: { orderBy: { createdAt: "desc" }, include: { user: { select: { email: true } } } },
      validationEvidence: { orderBy: { createdAt: "desc" } },
      validationRuns: { orderBy: { createdAt: "desc" }, take: 20 },
      artefacts: true,
      defects: { orderBy: { createdAt: "desc" } },
    },
  });
  if (!request) return null;

  const criteria = parseArray(request.brd?.acceptanceCriteria);
  const decision = request.productDecision;
  const files: HandoverFile[] = [];
  const now = new Date().toISOString();

  files.push({
    name: "README.md",
    data: [
      `# Handover — ${request.title}`,
      "",
      `**Workspace:** ${request.company.name}`,
      `**Request status:** ${request.status}`,
      `**Prepared:** ${now}`,
      "",
      "This pack is development-ready preparation. MyLittleBA did not write or push code.",
      "",
      "## Contents",
      "- `spec.md` — BRD, acceptance criteria and Gherkin",
      "- `plan.md` — implementation plan",
      "- `stories/` — sized, code-aware stories with per-discipline changes",
      "- `diagrams/` — Mermaid sources (editable)",
      request.prototype ? "- `prototype.html` — clickable prototype" : "",
      "- `qa/` — QA rules and Playwright drafts",
      "- `validation/` — before/after runs and sealed evidence",
      request.artefacts.some((artefact) => artefact.kind === "business-case")
        ? "- `business-case.md` — problem, options and recommendation"
        : "",
      "- `traceability.csv` — acceptance criteria traced to stories, tests and runs",
      request.artefacts.some((artefact) => artefact.kind === "uat-pack")
        ? "- `uat/` — UAT scenarios, results and defects"
        : "",
      request.artefacts.some((artefact) => artefact.kind === "change-pack")
        ? "- `change/` — user guide, training outline, comms and FAQ"
        : "",
      "- `manifest.json` — versions, approvals and counts",
      "",
      "## Decisions",
      decision
        ? `Product owner: **${decision.decision}** (${decision.validatedAt ? "accepted" : "awaiting BA"}) — ${decision.rationale}`
        : "No product decision recorded.",
      "",
      "## Approvals",
      ...(request.approvals.length
        ? request.approvals.map(
            (approval) =>
              `- ${approval.decision} by ${approval.user?.email ?? "unknown"} on ${approval.createdAt.toISOString().slice(0, 10)}${approval.note ? ` — ${approval.note}` : ""}`
          )
        : ["- No approvals recorded."]),
      "",
    ]
      .filter(Boolean)
      .join("\n"),
  });

  files.push({
    name: "spec.md",
    data: [
      `# ${request.title}`,
      "",
      request.description,
      "",
      "## Business requirements",
      request.brd?.narrative ?? "(no BRD)",
      "",
      "## Acceptance criteria",
      ...(criteria.length ? criteria.map((criterion) => `- [ ] ${criterion}`) : ["- (none)"]),
      "",
      "## Gherkin",
      "```gherkin",
      request.brd?.gherkin ?? "",
      "```",
      "",
    ].join("\n"),
  });

  files.push({
    name: "plan.md",
    data: [
      `# Implementation plan — ${request.title}`,
      "",
      request.plan?.summary ?? "(no plan)",
      "",
      ...(request.plan
        ? (JSON.parse(request.plan.steps) as string[]).map((step, index) => `${index + 1}. ${step}`)
        : []),
      "",
      "## Likely files",
      ...(request.plan
        ? (JSON.parse(request.plan.files) as string[]).map((file) => `- \`${file}\``)
        : []),
      "",
    ].join("\n"),
  });

  if (request.stories.length > 0) {
    files.push({
      name: "stories/index.md",
      data: [
        `# Stories — ${request.title}`,
        "",
        "| Key | Title | Size | Points | Confidence |",
        "| --- | --- | --- | --- | --- |",
        ...request.stories.map(
          (story) =>
            `| ${story.key} | ${story.title.replace(/\|/g, "/")} | ${story.size} | ${story.points ?? "—"} | ${story.confidence} |`
        ),
        "",
      ].join("\n"),
    });

    for (const story of request.stories) {
      const acceptance = parseArray(story.acceptance);
      const storyFiles = parseArray(story.files);
      const rules = (() => {
        try {
          const parsed = JSON.parse(story.qaRules);
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      })() as { given?: string; when?: string; then?: string }[];

      files.push({
        name: `stories/${story.key}-${slugify(story.title)}.md`,
        data: [
          `# ${story.key} · ${story.title}`,
          "",
          `**Size:** ${story.size} (${story.points ?? "?"} pts) · **Confidence:** ${story.confidence} · **v${story.version}**`,
          story.epic ? `**Epic:** ${story.epic}` : "",
          "",
          story.asA ? `As ${story.asA}, I want ${story.iWant}, so that ${story.soThat}.` : "",
          "",
          "## Acceptance criteria",
          ...(acceptance.length ? acceptance.map((item) => `- [ ] ${item}`) : ["- (none)"]),
          "",
          "## Changes",
          story.frontend ? `- **Frontend:** ${story.frontend}` : "",
          story.backend ? `- **Backend:** ${story.backend}` : "",
          story.ux ? `- **UX:** ${story.ux}` : "",
          story.testing ? `- **Testing:** ${story.testing}` : "",
          "",
          "## Files",
          ...(storyFiles.length ? storyFiles.map((file) => `- \`${file}\``) : ["- (none listed)"]),
          "",
          "## QA rules",
          ...(rules.length
            ? rules.map(
                (rule) => `- Given ${rule.given ?? ""} when ${rule.when ?? ""} then ${rule.then ?? ""}`
              )
            : ["- (none)"]),
          "",
          "## Playwright draft",
          "```ts",
          story.playwright,
          "```",
          "",
        ]
          .filter((line) => line !== "")
          .join("\n"),
      });

      files.push({
        name: `qa/playwright/${story.key}.spec.ts`,
        data: story.playwright || `// ${story.title}\n`,
      });
    }
  }

  if (request.diagrams.length > 0) {
    files.push({
      name: "diagrams/index.md",
      data: [
        `# Diagrams — ${request.title}`,
        "",
        ...request.diagrams.map(
          (diagram) =>
            `- ${diagram.kind}: ${diagram.title} (v${diagram.version}${diagram.editedAt ? ", edited" : ""})`
        ),
        "",
      ].join("\n"),
    });
    for (const diagram of request.diagrams) {
      files.push({
        name: `diagrams/${slugify(diagram.kind)}.mmd`,
        data: `${diagram.source}\n`,
      });
    }
  }

  if (request.prototype) {
    files.push({ name: "prototype.html", data: request.prototype.html });
  }

  files.push({
    name: "qa/rules.md",
    data: [
      `# QA rules — ${request.title}`,
      "",
      ...(request.stories.length
        ? request.stories.flatMap((story) => {
            const rules = (() => {
              try {
                const parsed = JSON.parse(story.qaRules);
                return Array.isArray(parsed) ? parsed : [];
              } catch {
                return [];
              }
            })() as { given?: string; when?: string; then?: string }[];
            return [
              `## ${story.key} · ${story.title}`,
              ...(rules.length
                ? rules.map(
                    (rule) =>
                      `- Given ${rule.given ?? ""} when ${rule.when ?? ""} then ${rule.then ?? ""}`
                  )
                : ["- (none)"]),
              "",
            ];
          })
        : ["No stories prepared.", ""]),
    ].join("\n"),
  });

  const artefactOf = (kind: string) =>
    request.artefacts.find((artefact) => artefact.kind === kind) ?? null;
  const businessCase = parseBusinessCase(artefactOf("business-case")?.payload);
  const uatPack = parseUatPack(artefactOf("uat-pack")?.payload);
  const changePack = parseChangePack(artefactOf("change-pack")?.payload);

  if (businessCase) {
    files.push({
      name: "business-case.md",
      data: [
        `# Business case — ${request.title}`,
        "",
        "## Problem",
        businessCase.problem,
        "",
        "## Options",
        "| Option | Cost | Benefit | Risk | Recommended |",
        "| --- | --- | --- | --- | --- |",
        ...businessCase.options.map(
          (option) =>
            `| ${option.name.replace(/\|/g, "/")} | ${option.cost.replace(/\|/g, "/")} | ${option.benefit.replace(/\|/g, "/")} | ${option.risk.replace(/\|/g, "/")} | ${option.recommended ? "yes" : "no"} |`
        ),
        "",
        "## Recommendation",
        businessCase.recommendation,
        "",
        "## Benefits",
        ...businessCase.benefits.map((item) => `- ${item}`),
        "",
        "## Risks",
        ...businessCase.risks.map((item) => `- ${item}`),
        "",
        "## Success measures",
        ...businessCase.successMeasures.map((item) => `- ${item}`),
        "",
        "## Assumptions",
        ...(businessCase.assumptions.length
          ? businessCase.assumptions.map((item) => `- ${item}`)
          : ["- (none recorded)"]),
        "",
      ].join("\n"),
    });
  }

  const traceabilityStories: TraceabilityStory[] = request.stories.map((story) => {
    let qaRuleCount = 0;
    try {
      const parsed = JSON.parse(story.qaRules);
      if (Array.isArray(parsed)) qaRuleCount = parsed.length;
    } catch {
      qaRuleCount = 0;
    }
    return {
      key: story.key,
      title: story.title,
      acceptance: parseArray(story.acceptance),
      qaRuleCount,
    };
  });
  const handoverStoryKeyById = new Map(request.stories.map((story) => [story.id, story.key]));
  const traceabilityRuns: TraceabilityRun[] = request.validationRuns.map((run) => ({
    storyId: run.storyId ? (handoverStoryKeyById.get(run.storyId) ?? null) : null,
    status: run.status,
    phase: run.phase,
  }));
  const traceabilityRows = buildTraceability({
    criteria,
    stories: traceabilityStories,
    tasks: request.deliveryTasks.map((task) => ({
      role: task.role,
      status: task.status,
      title: task.title,
    })),
    runs: traceabilityRuns,
    approved: request.approvals.some(
      (approval) => approval.decision.toUpperCase() === "ACCEPTED"
    ),
  });
  files.push({
    name: "traceability.csv",
    data: traceabilityCsv(traceabilityRows),
  });

  if (uatPack) {
    files.push({
      name: "uat/plan.md",
      data: [
        `# UAT pack — ${request.title}`,
        "",
        uatPack.intro,
        "",
        ...uatPack.scenarios.flatMap((scenario) => [
          `## ${scenario.title}`,
          "",
          `**Criterion:** ${scenario.criterion}`,
          `**Status:** ${scenario.status}${scenario.testedBy ? ` — ${scenario.testedBy}` : ""}${scenario.testedAt ? ` on ${scenario.testedAt.slice(0, 10)}` : ""}`,
          "",
          "### Steps",
          ...scenario.steps.map((step, index) => `${index + 1}. ${step}`),
          "",
          `**Expected:** ${scenario.expected}`,
          "",
          `**Data:** ${scenario.data}`,
          "",
          scenario.notes ? `**Notes:** ${scenario.notes}` : "",
          "",
        ]),
      ]
        .filter((line) => line !== "")
        .join("\n"),
    });
  }

  if (request.defects.length > 0) {
    files.push({
      name: "uat/defects.md",
      data: [
        `# UAT defects — ${request.title}`,
        "",
        "| Defect | Severity | Status | Owner | Logged |",
        "| --- | --- | --- | --- | --- |",
        ...request.defects.map(
          (defect) =>
            `| ${defect.title.replace(/\|/g, "/")} | ${defect.severity} | ${defect.status} | ${defect.ownerName ?? "—"} | ${defect.createdAt.toISOString().slice(0, 10)} |`
        ),
        "",
        ...request.defects.flatMap((defect) => [
          `## ${defect.title}`,
          "",
          defect.steps ? `**Steps:** ${defect.steps}` : "",
          defect.expected ? `**Expected:** ${defect.expected}` : "",
          defect.actual ? `**Actual:** ${defect.actual}` : "",
          "",
        ]),
      ]
        .filter((line) => line !== "")
        .join("\n"),
    });
  }

  if (changePack) {
    files.push({
      name: "change/user-guide.md",
      data: changePack.userGuide,
    });
    files.push({
      name: "change/training-outline.md",
      data: changePack.trainingOutline,
    });
    files.push({
      name: "change/comms-email.md",
      data: changePack.commsEmail,
    });
    files.push({
      name: "change/faq.md",
      data: [
        `# FAQ — ${request.title}`,
        "",
        ...(changePack.faq.length
          ? changePack.faq.flatMap((item) => [
              `## ${item.question}`,
              "",
              item.answer,
              "",
            ])
          : ["No FAQ recorded."]),
      ].join("\n"),
    });
  }

  const evidenceFiles: string[] = [];
  for (const evidence of request.validationEvidence) {
    const story = request.stories.find((candidate) => candidate.id === evidence.storyId);
    const before = request.validationRuns.find((run) => run.id === evidence.beforeRunId);
    const after = request.validationRuns.find((run) => run.id === evidence.afterRunId);
    evidenceFiles.push(
      validationEvidenceMarkdown({
        requestTitle: request.title,
        story: story
          ? { key: story.key, title: story.title, acceptance: parseArray(story.acceptance) }
          : null,
        before: before
          ? {
              status: before.status,
              url: before.url,
              detail: before.detail,
              steps: parseArray(before.steps),
            }
          : null,
        after: after
          ? {
              status: after.status,
              url: after.url,
              detail: after.detail,
              steps: parseArray(after.steps),
            }
          : { status: "missing", url: "—", detail: "Deleted", steps: [] },
        verdict: evidence.verdict,
        note: evidence.note,
        approvedAt: evidence.approvedAt,
      })
    );
  }

  files.push({
    name: "validation/evidence.md",
    data:
      evidenceFiles.join("\n---\n\n") ||
      `# Validation evidence — ${request.title}\n\nNo evidence has been sealed.\n`,
  });

  files.push({
    name: "validation/runs.md",
    data: [
      `# Validation runs — ${request.title}`,
      "",
      ...(request.validationRuns.length
        ? request.validationRuns.map(
            (run) =>
              `- ${run.phase} · ${run.status} · ${run.url} · ${run.detail || "—"}`
          )
        : ["No runs."]),
      "",
    ].join("\n"),
  });

  files.push({
    name: "manifest.json",
    data: JSON.stringify(
      {
        format: "MyLittleBA.handover.v1",
        generatedAt: now,
        request: { id: request.id, title: request.title, status: request.status },
        workspace: request.company.name,
        productDecision: decision
          ? {
              decision: decision.decision,
              accepted: Boolean(decision.validatedAt),
              portfolioRank: decision.portfolioRank,
            }
          : null,
        approvals: request.approvals.map((approval) => ({
          decision: approval.decision,
          by: approval.user?.email ?? null,
          at: approval.createdAt.toISOString(),
        })),
        stories: request.stories.map((story) => ({
          key: story.key,
          title: story.title,
          size: story.size,
          points: story.points,
          version: story.version,
          edited: Boolean(story.editedAt),
        })),
        diagrams: request.diagrams.map((diagram) => ({
          kind: diagram.kind,
          title: diagram.title,
          version: diagram.version,
          edited: Boolean(diagram.editedAt),
        })),
        prototype: request.prototype ? "prototype.html" : null,
        evidence: request.validationEvidence.map((item) => ({
          verdict: item.verdict,
          approvedAt: item.approvedAt?.toISOString() ?? null,
        })),
        handoffs: request.deliveryTasks.map((task) => ({
          role: roleLabel(task.role),
          title: task.title,
          status: task.status,
        })),
        artefacts: request.artefacts.map((artefact) => ({
          kind: artefact.kind,
          status: artefact.status,
          model: artefact.model,
          updatedAt: artefact.updatedAt.toISOString(),
        })),
        defects: request.defects.map((defect) => ({
          title: defect.title,
          severity: defect.severity,
          status: defect.status,
        })),
        traceability: {
          rows: traceabilityRows.length,
          covered: traceabilityRows.filter((row) => row.covered).length,
        },
      },
      null,
      2
    ),
  });

  return {
    filename: `MyLittleBA-handover-${slugify(request.title)}.zip`,
    files,
  };
}
