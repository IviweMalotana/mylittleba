import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { statusLabel } from "@/lib/pipeline-view";
import { OUTPUT_GROUP_ORDER, outputGroupForKind } from "@/lib/output-groups";
import { featureChangeKindLabel } from "@/lib/feature-changes";
import { FeaturesTable, type FeatureOutputLink, type FeatureRow } from "@/components/FeaturesTable";

export const dynamic = "force-dynamic";

const CHANGE_KINDS = ["design", "uml", "stories", "tests", "bugs", "code", "release"] as const;

const BA_OUTPUTS: Array<{ kind: string; label: string; href: string }> = [
  { kind: "ba-business-case", label: "Business case", href: "/ba/business-case" },
  { kind: "ba-compliance", label: "Compliance & risk", href: "/ba/compliance" },
  { kind: "ba-systems", label: "Systems & process", href: "/ba/systems" },
  { kind: "ba-measurement", label: "Measurement plan", href: "/ba/measurement" },
  { kind: "ba-adoption", label: "Change & adoption", href: "/ba/adoption" },
  { kind: "ba-uat", label: "UAT pack", href: "/ba/uat" },
];

function parseDeps(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function scoreOf(decision: { value: number | null; risk: number | null; confidence: number | null } | null) {
  if (!decision?.value || !decision?.risk || !decision?.confidence) return null;
  return Math.round(((decision.value * decision.confidence) / decision.risk) * 10) / 10;
}

export default async function PrioritiesPage() {
  const user = await requireUser();
  const requests = await db.request.findMany({
    where: { companyId: user.companyId },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      title: true,
      description: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      productDecision: true,
      featureChanges: { select: { kind: true, summary: true } },
      build: { select: { branch: true } },
      pullReq: { select: { number: true, url: true, title: true } },
      checks: { select: { passed: true } },
    },
  });

  const rows: FeatureRow[] = requests.map((request) => {
    const changeByKind = new Map(request.featureChanges.map((item) => [item.kind, item]));
    const outputs: FeatureOutputLink[] = [
      ...CHANGE_KINDS.map((kind) => {
        const change = changeByKind.get(kind);
        return {
          kind,
          label: featureChangeKindLabel(kind),
          href: `/requests/${request.id}/changes/${kind}`,
          available: Boolean(change) && change?.summary !== "Could not generate",
        };
      }),
      ...BA_OUTPUTS.map((item) => ({
        kind: item.kind,
        label: item.label,
        href: `/requests/${request.id}${item.href}`,
        available: true,
      })),
    ];
    const ordered: FeatureOutputLink[] = OUTPUT_GROUP_ORDER.flatMap((group) =>
      outputs.filter((item) => outputGroupForKind(item.kind) === group)
    );
    const decision = request.productDecision;
    return {
      id: request.id,
      title: request.title,
      description: request.description.replace(/\s+/g, " ").trim(),
      status: request.status,
      statusLabel: statusLabel(request.status),
      decision: decision?.decision ?? "REVIEW",
      value: decision?.value ?? 3,
      risk: decision?.risk ?? 3,
      confidence: decision?.confidence ?? 3,
      score: scoreOf(decision),
      rationale: decision?.rationale ?? "",
      dependencies: parseDeps(decision?.dependencies),
      updatedAt: request.updatedAt.toISOString(),
      createdAt: request.createdAt.toISOString(),
      outputs: ordered,
      outputCount: ordered.filter((item) => item.available).length,
      pr: request.pullReq
        ? {
            number: request.pullReq.number ?? 0,
            url: request.pullReq.url,
            title: request.pullReq.title ?? "",
          }
        : null,
      checksPassed: request.checks.filter((check) => check.passed).length,
      checksTotal: request.checks.length,
    };
  });

  return (
    <div className="ws-shell">
      <header className="ft-head">
        <h1>Priorities</h1>
        <span className="ft-head-count">{rows.length} features</span>
      </header>
      <FeaturesTable rows={rows} canManage={can.runPipeline(user.role)} />
    </div>
  );
}
