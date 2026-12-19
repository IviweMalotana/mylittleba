import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { features } from "@/lib/env";
import { can } from "@/lib/auth";
import { isHttpUrl } from "@/lib/company-config";
import { deleteKnowledge } from "@/app/actions/knowledge";
import { deleteCompanyAsset } from "@/app/actions/assets";
import {
  AddNoteForm,
  CompanyProfileForm,
  UploadKnowledge,
} from "@/components/KnowledgeForms";
import { AddAssetForm, type AssetKindOption } from "@/components/AssetForms";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  note: "Note",
  document: "Document",
  voice: "Voice",
};

const ASSET_KIND_OPTIONS: AssetKindOption[] = [
  { value: "design-rule", label: "Design rule" },
  { value: "copy-rule", label: "Copy rule" },
  { value: "brand", label: "Brand" },
  { value: "component", label: "Component" },
  { value: "prototype", label: "Prototype" },
  { value: "screenshot", label: "Screenshot" },
  { value: "document", label: "Document" },
  { value: "other", label: "Other" },
];

function preview(text: string, limit = 240): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

export default async function KnowledgePage() {
  const user = await requireUser();
  const manage = can.manageCompany(user.role);

  const [company, items, assets] = await Promise.all([
    db.company.findUnique({
      where: { id: user.companyId },
      select: { name: true, about: true, voice: true },
    }),
    db.knowledgeItem.findMany({
      where: { companyId: user.companyId },
      orderBy: { createdAt: "desc" },
      take: 40,
    }),
    db.companyAsset.findMany({
      where: { companyId: user.companyId },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  ]);

  // Group by kind in the declared order; anything unexpected lands under Other.
  const assetGroups = ASSET_KIND_OPTIONS.map((kind) => ({
    kind: kind.value,
    label: kind.label,
    items: assets.filter((asset) => asset.kind === kind.value),
  })).filter((group) => group.items.length > 0);

  const unknownAssets = assets.filter(
    (asset) => !ASSET_KIND_OPTIONS.some((kind) => kind.value === asset.kind)
  );
  if (unknownAssets.length > 0) {
    assetGroups.push({ kind: "unknown", label: "Other", items: unknownAssets });
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <Link
            href="/dashboard"
            className="small muted"
            style={{ display: "inline-block", marginBottom: 10 }}
          >
            ← Workspace
          </Link>
          <p className="eyebrow">Company voice</p>
          <h1>What MyLittleBA should know</h1>
          <p className="lede">
            The context MyLittleBA reads before it talks to a stakeholder. Keep it short
            and specific: what {company?.name ?? "the company"} does, how it speaks,
            and the recordings or notes that explain the work.
          </p>
        </div>
        <Link href="/requests/new" className="btn">
          New request
        </Link>
      </header>

      <div className="two-col">
        <CompanyProfileForm about={company?.about ?? ""} voice={company?.voice ?? ""} />
        <UploadKnowledge deepgramEnabled={features.deepgram} />
      </div>

      <AddNoteForm />

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Design &amp; copy assets</h2>
            <p className="muted small">
              The UX, copy, release and help agents read these before drafting.
              Write rules as strict do/don&apos;t statements.
            </p>
          </div>
        </div>
        <div className="panel-body stack">
          {manage && <AddAssetForm kinds={ASSET_KIND_OPTIONS} />}

          {assets.length === 0 ? (
            <p className="muted">
              No assets yet. Add a prototype or screenshot URL, or write down the
              design and copy rules the agents must follow.
            </p>
          ) : (
            assetGroups.map((group) => (
              <div key={group.kind}>
                <p className="eyebrow">{group.label}</p>
                <ul className="knowledge-list">
                  {group.items.map((asset) => (
                    <li key={asset.id}>
                      <div className="knowledge-main">
                        <div className="knowledge-title">{asset.title}</div>
                        {asset.description && (
                          <p className="muted small knowledge-preview">
                            {asset.description}
                          </p>
                        )}
                        {asset.url && isHttpUrl(asset.url) && (
                          <p className="small">
                            <a
                              href={asset.url}
                              target="_blank"
                              rel="noreferrer noopener"
                            >
                              {asset.url}
                            </a>
                          </p>
                        )}
                        {asset.content && (
                          <p className="muted small knowledge-preview">
                            {preview(asset.content)}
                          </p>
                        )}
                        <p className="muted small">
                          {asset.createdAt.toLocaleDateString("en-GB", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </p>
                      </div>
                      {manage && (
                        <form action={deleteCompanyAsset}>
                          <input type="hidden" name="id" value={asset.id} />
                          <button className="link-button" type="submit">
                            Remove
                          </button>
                        </form>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Knowledge</h2>
            <p className="muted small">
              {items.length} item{items.length === 1 ? "" : "s"}
            </p>
          </div>
        </div>
        <div className="panel-body">
          {items.length === 0 ? (
            <p className="muted">
              Nothing yet. Upload a call recording, paste a decision, or write down
              how the business works.
            </p>
          ) : (
            <ul className="knowledge-list">
              {items.map((item) => (
                <li key={item.id}>
                  <div className="knowledge-main">
                    <div className="knowledge-title">
                      <span className={`badge ${item.kind}`}>{KIND_LABEL[item.kind] ?? item.kind}</span>
                      {item.title}
                    </div>
                    <p className="muted small knowledge-preview">
                      {item.content.replace(/\s+/g, " ").slice(0, 220)}
                      {item.content.length > 220 ? "…" : ""}
                    </p>
                    <p className="muted small">
                      {item.source ? `${item.source} · ` : ""}
                      {item.createdAt.toLocaleDateString("en-GB", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </p>
                  </div>
                  <form action={deleteKnowledge}>
                    <input type="hidden" name="id" value={item.id} />
                    <button className="link-button" type="submit">
                      Remove
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
