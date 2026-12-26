import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { can } from "@/lib/auth";
import { BusinessCasePanel } from "@/components/BusinessCasePanel";
import { ChangePackPanel } from "@/components/ChangePackPanel";
import { UatPanel } from "@/components/UatPanel";
import {
  AdoptionSection,
  ComplianceSection,
  GenerateBaPlanButton,
  MeasurementSection,
  SystemsSection,
} from "@/components/BaOutputSections";
import {
  parseBusinessCase,
  parseChangePack,
  parseUatPack,
  type BusinessCasePayload,
  type ChangePackPayload,
  type UatPayload,
} from "@/lib/artefacts";
import { BA_PLAN_KIND, parseBaWorkspace } from "@/lib/ba-workspace";

export const dynamic = "force-dynamic";

const KINDS = {
  "business-case": {
    label: "Business case",
    blurb: "Problem, options, recommendation, benefits, risks and success measures.",
  },
  measurement: {
    label: "Measurement plan",
    blurb: "Baseline, target, current value, data source, owner and review date for each measure.",
  },
  compliance: {
    label: "Compliance & risk",
    blurb: "Legal, privacy, accessibility, operational resilience, financial controls and safety accountability.",
  },
  adoption: {
    label: "Change & adoption",
    blurb: "User guide, training, comms, FAQ and the affected-audience adoption plan.",
  },
  systems: {
    label: "Systems & process",
    blurb: "Upstream and downstream systems, data exchanged, owners and failure impact.",
  },
  uat: {
    label: "UAT pack",
    blurb: "Business acceptance scenarios, recorded results, defect register and sign-off.",
  },
} as const;

type Kind = keyof typeof KINDS;

export default async function BaOutputPage(props: {
  params: Promise<{ id: string; kind: string }>;
}) {
  const params = await props.params;
  if (!(params.kind in KINDS)) notFound();
  const kind = params.kind as Kind;
  const user = await requireUser();
  const request = await db.request.findFirst({
    where: { id: params.id, companyId: user.companyId },
    select: {
      id: true,
      artefacts: {
        select: { kind: true, payload: true, model: true, updatedAt: true },
      },
      defects: {
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          title: true,
          severity: true,
          status: true,
          steps: true,
          expected: true,
          actual: true,
          ownerName: true,
          createdAt: true,
        },
      },
    },
  });
  if (!request) redirect("/dashboard");

  const canManage = can.runPipeline(user.role);
  const canTest = can.runPipeline(user.role) || can.runVerification(user.role);
  const byKind = new Map(request.artefacts.map((row) => [row.kind, row]));
  const planRow = byKind.get(BA_PLAN_KIND);
  const plan = parseBaWorkspace(planRow?.payload);
  const updated = (value: Date | undefined) =>
    value ? value.toISOString().slice(0, 16).replace("T", " ") : null;
  const meta = KINDS[kind];

  return (
    <div className="ws-change-detail">
      <div className="row" style={{ marginBottom: 12 }}>
        <Link href={`/requests/${request.id}`} className="small muted">
          ← Back to request
        </Link>
      </div>
      <header className="page-head" style={{ marginBottom: 20 }}>
        <div>
          <p className="eyebrow" style={{ marginBottom: 6 }}>BA output</p>
          <h1>{meta.label}</h1>
          <p className="small muted" style={{ margin: "8px 0 0" }}>{meta.blurb}</p>
        </div>
        {["measurement", "compliance", "adoption", "systems"].includes(kind) && canManage && (
          <GenerateBaPlanButton
            requestId={request.id}
            hasPlan={Boolean(plan)}
            returnKind={kind}
          />
        )}
      </header>

      {kind === "business-case" && (
        <BusinessCasePanel
          requestId={request.id}
          payload={parseBusinessCase(byKind.get("business-case")?.payload) as BusinessCasePayload | null}
          model={byKind.get("business-case")?.model ?? null}
          updatedAt={updated(byKind.get("business-case")?.updatedAt)}
          canManage={canManage}
        />
      )}

      {kind === "measurement" && (
        <section className="panel">
          <div className="panel-body">
            <MeasurementSection requestId={request.id} plan={plan} canManage={canManage} />
          </div>
        </section>
      )}

      {kind === "compliance" && (
        <section className="panel">
          <div className="panel-body">
            <ComplianceSection requestId={request.id} plan={plan} canManage={canManage} />
          </div>
        </section>
      )}

      {kind === "adoption" && (
        <>
          <div style={{ marginBottom: 16 }}>
            <ChangePackPanel
              requestId={request.id}
              payload={parseChangePack(byKind.get("change-pack")?.payload) as ChangePackPayload | null}
              model={byKind.get("change-pack")?.model ?? null}
              updatedAt={updated(byKind.get("change-pack")?.updatedAt)}
              canManage={canManage}
            />
          </div>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Adoption plan</h2>
                <p>Who is affected, how they hear about it and how they are trained.</p>
              </div>
            </div>
            <div className="panel-body">
              <AdoptionSection requestId={request.id} plan={plan} canManage={canManage} />
            </div>
          </section>
        </>
      )}

      {kind === "systems" && (
        <section className="panel">
          <div className="panel-body">
            <SystemsSection requestId={request.id} plan={plan} canManage={canManage} />
          </div>
        </section>
      )}

      {kind === "uat" && (
        <UatPanel
          requestId={request.id}
          payload={parseUatPack(byKind.get("uat-pack")?.payload) as UatPayload | null}
          defects={request.defects.map((defect) => ({
            id: defect.id,
            title: defect.title,
            severity: defect.severity,
            status: defect.status,
            steps: defect.steps,
            expected: defect.expected,
            actual: defect.actual,
            ownerName: defect.ownerName,
            createdAt: defect.createdAt.toISOString(),
          }))}
          model={byKind.get("uat-pack")?.model ?? null}
          updatedAt={updated(byKind.get("uat-pack")?.updatedAt)}
          canManage={canManage}
          canTest={canTest}
        />
      )}
    </div>
  );
}
