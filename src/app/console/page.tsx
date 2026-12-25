import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/guards";
import { env } from "@/lib/env";
import { refreshConsole } from "@/app/actions/console";
import { ConsoleNav } from "./ConsoleNav";
import {
  latestSnapshots,
  snapshotsSince,
  type SnapshotRow,
} from "@/lib/console/collect";
import { consoleProducts, type ConsoleProduct } from "@/lib/console/products";
import { sumTotals, type ProductMetrics } from "@/lib/console/types";
import { getOpsStatus, parseOpsDetail, type OpsKindStatus } from "@/lib/ops";

export const dynamic = "force-dynamic";
export const metadata = { title: { absolute: "Platform console" } };

const USAGE_LABELS: Record<string, string> = {
  workspaces: "Workspaces",
  activeWorkspaces: "Active workspaces",
  members: "Members",
  requests30d: "Requests, 30d",
  runs30d: "Agent runs, 30d",
  orders30d: "Orders, 30d",
  revenue30dZar: "Revenue, 30d",
  ordersMonth: "Orders, month to date",
  revenueMonthZar: "Revenue, month to date",
  subscriptions: "Subscriptions",
  customers: "Customers",
  products: "Products",
  documents: "Documents",
  sessions30d: "Sessions, 30d",
  minutes30d: "Minutes, 30d",
};

const PIPELINE_LABELS: Record<string, string> = {
  awaitingApproval: "Awaiting approval",
  readyForDev: "Ready for dev",
  failedJobs: "Failed jobs",
  inProduction: "In production",
  awaitingFulfilment: "Awaiting fulfilment",
  paymentFailed: "Payment failed",
};

const HEALTH_LABELS: Record<string, string> = {
  database: "Database",
  aiProvider: "AI provider",
  uptimeMonitor: "Uptime monitor",
  offsiteBackups: "Offsite backups",
  billing: "Billing",
  transcribe: "Transcription",
};

const BATON_UPTIME_WORKFLOW =
  "https://github.com/IviweMalotana/mylittleba/actions/workflows/ops-uptime.yml";
const BATON_BACKUP_WORKFLOW =
  "https://github.com/IviweMalotana/mylittleba/actions/workflows/ops-backup.yml";

function zar(value: number): string {
  return new Intl.NumberFormat("en-ZA", {
    style: "currency",
    currency: "ZAR",
    maximumFractionDigits: 0,
  }).format(value);
}

function nativeMoney(value: number, currency: string): string {
  return new Intl.NumberFormat("en-ZA", {
    style: "currency",
    currency,
    maximumFractionDigits: currency === "ZAR" ? 0 : 2,
  }).format(value);
}

function usd(value: number): string {
  return `$${value.toFixed(value < 1 ? 3 : 2)}`;
}

function number(value: number): string {
  return value.toLocaleString("en-ZA");
}

/** "revenueMonthZar" -> "Revenue month ZAR". Known keys win. */
function humanize(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/\bZar\b/g, "ZAR")
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function usageValue(key: string, value: number): string {
  return /Zar$/.test(key) ? zar(value) : number(value);
}

function usageSummary(metrics: ProductMetrics): string {
  const entries: string[] = [];
  const labels: Array<[string, string]> = [
    ["workspaces", "workspaces"],
    ["activeWorkspaces", "active"],
    ["members", "members"],
    ["requests30d", "requests"],
    ["orders30d", "orders"],
    ["sessions30d", "sessions"],
    ["minutes30d", "minutes"],
  ];
  for (const [key, label] of labels) {
    const value = metrics.usage[key];
    if (typeof value === "number" && value > 0) {
      entries.push(`${number(value)} ${label}`);
    }
    if (entries.length >= 3) break;
  }
  return entries.length > 0 ? entries.join(" / ") : "No activity recorded";
}

function lastCapturedAt(rows: SnapshotRow[]): string | null {
  if (rows.length === 0) return null;
  return rows.reduce(
    (latest, row) => (row.capturedAt > latest ? row.capturedAt : latest),
    rows[0].capturedAt
  );
}

/** The console's single-sign-on entry point for a product. */
function ssoLink(id: string, next?: string): string {
  const base = `/api/sso/start?product=${id}`;
  return next ? `${base}&next=${encodeURIComponent(next)}` : base;
}

function adminLink(id: string): string {
  if (id === "MyLittleBA") return ssoLink("MyLittleBA", "/admin");
  if (id === "sales") return ssoLink("sales", "/admin");
  if (id === "scam") return ssoLink("scam", "/account");
  return ssoLink("bdp");
}

function Rows({ items }: { items: Array<[string, string]> }) {
  if (items.length === 0) {
    return <p className="small muted" style={{ margin: 0 }}>Nothing reported.</p>;
  }
  return (
    <dl style={{ margin: 0 }}>
      {items.map(([label, value]) => (
        <div
          key={label}
          style={{
            display: "flex",
            justifyContent: "space-between",
            gap: 16,
            padding: "7px 0",
            borderBottom: "1px solid #ededed",
          }}
        >
          <dt className="small muted" style={{ margin: 0 }}>
            {label}
          </dt>
          <dd className="small" style={{ margin: 0, textAlign: "right" }}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3
        className="small muted"
        style={{
          margin: "0 0 6px",
          textTransform: "uppercase",
          letterSpacing: "0.12em",
          fontWeight: 600,
        }}
      >
        {title}
      </h3>
      {children}
    </div>
  );
}

function revenueItems(metrics: ProductMetrics): Array<[string, string]> {
  const { revenue } = metrics;
  return [
    ["MRR", nativeMoney(revenue.mrr, revenue.currency)],
    ["ARR", nativeMoney(revenue.arr, revenue.currency)],
    ["Active subscriptions", number(revenue.activeSubscriptions)],
    ["Past due", number(revenue.pastDue)],
    ["Free / trial", number(revenue.trialing)],
    [
      "Churned, 30d",
      revenue.churned30d === null ? "n/a" : number(revenue.churned30d),
    ],
  ];
}

function costItems(metrics: ProductMetrics): Array<[string, string]> {
  const { cost } = metrics;
  return [
    ["AI cost, MTD", usd(cost.monthToDateUsd)],
    ["AI cost, lifetime", usd(cost.lifetimeUsd)],
    ["Paid calls, MTD", number(cost.calls)],
    ["Tokens in, MTD", number(cost.tokensIn)],
    ["Tokens out, MTD", number(cost.tokensOut)],
  ];
}

function usageItems(metrics: ProductMetrics): Array<[string, string]> {
  return Object.entries(metrics.usage).map(([key, value]) => [
    USAGE_LABELS[key] ?? humanize(key),
    usageValue(key, value),
  ]);
}

function pipelineItems(metrics: ProductMetrics): Array<[string, string]> {
  return Object.entries(metrics.pipeline).map(([key, value]) => [
    PIPELINE_LABELS[key] ?? humanize(key),
    number(value),
  ]);
}

function healthItems(metrics: ProductMetrics): Array<[string, string]> {
  return Object.entries(metrics.health.checks).map(([key, ok]) => [
    HEALTH_LABELS[key] ?? humanize(key),
    ok ? "OK" : "Fail",
  ]);
}

function OpsCard({
  title,
  description,
  status,
  workflowUrl,
  adminUrl,
}: {
  title: string;
  description: string;
  status: OpsKindStatus;
  workflowUrl: string;
  adminUrl: string;
}) {
  const tone =
    status.state === "ok"
      ? "#2f6b3a"
      : status.state === "missing"
        ? "#6b7280"
        : "#8a3b2e";
  const detail = parseOpsDetail(status.check?.detail ?? null);
  const items: Array<[string, string]> = [
    [
      "Last check",
      status.check
        ? `${new Date(status.check.checkedAt).toLocaleString("en-ZA")}${
            status.ageMinutes !== null ? ` (${status.ageMinutes}m ago)` : ""
          }`
        : "Never",
    ],
    [
      "Last success",
      status.lastOkAt ? new Date(status.lastOkAt).toLocaleString("en-ZA") : "Never",
    ],
    ["Summary", status.check?.summary || "No check reported yet"],
  ];
  if (typeof detail.rows === "number") {
    items.push(["Rows backed up", number(detail.rows)]);
  }
  if (typeof detail.fileSha256 === "string") {
    items.push(["File SHA-256", `${detail.fileSha256.slice(0, 16)}…`]);
  }
  return (
    <div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: 12,
          alignItems: "baseline",
          marginBottom: 4,
        }}
      >
        <strong>{title}</strong>
        <span className="small" style={{ color: tone }}>
          {status.label}
        </span>
      </div>
      <p className="small muted" style={{ margin: "0 0 10px" }}>
        {description}
      </p>
      <Rows items={items} />
      <div className="small" style={{ marginTop: 10, display: "flex", gap: 14 }}>
        <a href={workflowUrl} target="_blank" rel="noreferrer">
          Workflow runs ↗
        </a>
        <a href={adminUrl}>MyLittleBA admin</a>
      </div>
    </div>
  );
}

function ProductPanel({
  product,
  row,
}: {
  product: ConsoleProduct;
  row: SnapshotRow | undefined;
}) {
  const metrics = row?.metrics ?? null;
  const live = Boolean(row?.ok && metrics);

  return (
    <section id={product.id} className="panel" style={{ marginTop: 20 }}>
      <div className="panel-head" style={{ alignItems: "flex-start" }}>
        <div>
          <h2>{product.name}</h2>
          <p className="small muted" style={{ margin: 0 }}>
            {product.description}
          </p>
        </div>
        <div style={{ textAlign: "right" }}>
          {live ? (
            <span className="badge ok">Live</span>
          ) : (
            <span className="badge bug">
              {row?.ok ? "No metrics" : row?.error ?? "Not captured"}
            </span>
          )}
          <div className="small" style={{ marginTop: 8 }}>
            <a href={ssoLink(product.id)}>
              App
            </a>
            {product.adminUrl && (
              <>
                {" / "}
                <a href={adminLink(product.id)}>
                  Admin
                </a>
              </>
            )}
          </div>
          {row && (
            <div className="small muted" style={{ marginTop: 4 }}>
              {new Date(row.capturedAt).toLocaleString("en-ZA")}
            </div>
          )}
        </div>
      </div>

      {metrics ? (
        <div className="panel-body">
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: 28,
            }}
          >
            <Block title="Revenue">
              <Rows items={revenueItems(metrics)} />
            </Block>
            <Block title="AI cost">
              <Rows items={costItems(metrics)} />
            </Block>
            <Block title="Usage">
              <Rows items={usageItems(metrics)} />
            </Block>
            <Block title="Pipeline">
              <Rows items={pipelineItems(metrics)} />
            </Block>
            <Block title={`Health · ${metrics.health.ok ? "OK" : "Attention"}`}>
              <Rows items={healthItems(metrics)} />
            </Block>
          </div>
        </div>
      ) : (
        <div className="panel-body">
          <p className="small muted" style={{ margin: 0 }}>
            {row
              ? row.error ?? "No metrics were returned by this product."
              : "No snapshot yet. Refresh to pull this product's numbers."}
          </p>
        </div>
      )}
    </section>
  );
}

export default async function ConsolePage() {
  const user = await requireUser();
  if (!user.isPlatformAdmin) notFound();
  if (!user.mfaEnabledAt) redirect("/console/login/mfa-setup");

  const history = await snapshotsSince(30);
  const latest = latestSnapshots(history);
  const byProduct = new Map(latest.map((row) => [row.product, row]));
  const metrics = latest
    .map((row) => row.metrics)
    .filter((row): row is ProductMetrics => row !== null);

  const usdZar = Number(env.CONSOLE_USD_ZAR_RATE);
  const totals = sumTotals(metrics, usdZar);
  const capturedAt = lastCapturedAt(latest);
  const products = consoleProducts();
  const ops = await getOpsStatus();

  return (
    <div className="appv2">
      <ConsoleNav>
        <form action={refreshConsole}>
          <button className="link-button small" type="submit">
            Refresh
          </button>
        </form>
      </ConsoleNav>
      <main className="appv2-body">
        <header className="page-head">
          <div>
            <p className="eyebrow">Platform</p>
            <h1>Console</h1>
            <p className="lede" style={{ marginTop: 8 }}>
              One sign-in. Pick a product below and it opens with its own
              session. The numbers underneath are aggregates only.
            </p>
          </div>
          <nav className="small muted" aria-label="On this page" style={{ display: "flex", gap: 16 }}>
            <a href="#comparison">Comparison</a>
            <a href="#operations">Operations</a>
            {products.map((product) => (
              <a key={product.id} href={`#${product.id}`}>
                {product.name}
              </a>
            ))}
          </nav>
        </header>

        <section aria-label="Products" style={{ marginTop: 24 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              gap: 18,
            }}
          >
            {products.map((product) => {
              const row = byProduct.get(product.id);
              const metric = row?.metrics ?? null;
              return (
                <a
                  key={product.id}
                  href={ssoLink(product.id)}
                  style={{
                    display: "block",
                    color: "inherit",
                    textDecoration: "none",
                    border: "1px solid #e6e6e6",
                    padding: "26px 26px 22px",
                    minHeight: 190,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "baseline",
                    }}
                  >
                    <span className="eyebrow" style={{ margin: 0 }}>
                      {row?.ok && metric ? "Live" : "Open"}
                    </span>
                    <span className="small muted">Enter →</span>
                  </div>
                  <h2
                    style={{
                      fontSize: 34,
                      lineHeight: 1.02,
                      letterSpacing: "-0.04em",
                      fontWeight: 400,
                      margin: "18px 0 8px",
                    }}
                  >
                    {product.name}
                  </h2>
                  <p className="small muted" style={{ margin: 0 }}>
                    {product.description}
                  </p>
                  <p className="small" style={{ marginTop: 18, marginBottom: 0 }}>
                    {metric
                      ? `${nativeMoney(
                          metric.revenue.mrr,
                          metric.revenue.currency
                        )} / mo · ${usd(metric.cost.monthToDateUsd)} AI, MTD`
                      : "Open the product"}
                  </p>
                </a>
              );
            })}
          </div>
        </section>

        <section style={{ marginTop: 44 }}>
          <div className="admin-stats">
            <div className="admin-stat">
              <span className="small muted">MRR (ZAR)</span>
              <strong>{zar(totals.mrrZar)}</strong>
            </div>
            <div className="admin-stat">
              <span className="small muted">ARR</span>
              <strong>{zar(totals.arrZar)}</strong>
            </div>
            <div className="admin-stat">
              <span className="small muted">AI cost, MTD</span>
              <strong>{zar(totals.costMonthToDateZar)}</strong>
            </div>
            <div className="admin-stat">
              <span className="small muted">Contribution</span>
              <strong>{zar(totals.contributionZar)}</strong>
            </div>
            <div className="admin-stat">
              <span className="small muted">Active / past due / free</span>
              <strong>
                {number(totals.activeSubscriptions)} / {number(totals.pastDue)} /{" "}
                {number(totals.trialing)}
              </strong>
            </div>
            <div className="admin-stat">
              <span className="small muted">Products healthy</span>
              <strong>
                {totals.healthyProducts} / {totals.products}
              </strong>
            </div>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>
            USD figures are converted at {env.CONSOLE_USD_ZAR_RATE} ZAR/USD
            (<code>CONSOLE_USD_ZAR_RATE</code>). AI cost is an estimate from
            token and minute pricing, not an invoice. Hosting and third-party
            APIs are excluded.
          </p>
          {capturedAt && (
            <p className="small muted">
              Last capture {new Date(capturedAt).toLocaleString("en-ZA")}.
            </p>
          )}
        </section>

        <section id="comparison" style={{ marginTop: 40 }}>
          <div className="panel-head">
            <h2>Comparison</h2>
            <span className="badge">{products.length}</span>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="audit-table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>MRR</th>
                  <th>AI cost MTD</th>
                  <th>Usage</th>
                  <th>Status</th>
                  <th>Open</th>
                </tr>
              </thead>
              <tbody>
                {products.map((product) => {
                  const row = byProduct.get(product.id);
                  const productMetrics = row?.metrics ?? null;
                  return (
                    <tr key={product.id}>
                      <td>
                        <strong>{product.name}</strong>
                        <div className="small muted">{product.description}</div>
                      </td>
                      <td>
                        {productMetrics
                          ? `${nativeMoney(
                              productMetrics.revenue.mrr,
                              productMetrics.revenue.currency
                            )} / mo`
                          : "\u2014"}
                      </td>
                      <td>
                        {productMetrics
                          ? `${usd(productMetrics.cost.monthToDateUsd)} (${number(
                              productMetrics.cost.calls
                            )} calls)`
                          : "\u2014"}
                      </td>
                      <td className="small">
                        {productMetrics ? usageSummary(productMetrics) : "\u2014"}
                      </td>
                      <td className="small">
                        {row ? (
                          row.ok && productMetrics ? (
                            <span style={{ color: "#2f6b3a" }}>Live</span>
                          ) : (
                            <span style={{ color: "#8a3b2e" }}>
                              {row.error ?? "No metrics"}
                            </span>
                          )
                        ) : (
                          <span className="muted">Not captured</span>
                        )}
                      </td>
                      <td className="small">
                        <a href={ssoLink(product.id)}>App</a>
                        {product.adminUrl && (
                          <>
                            {" / "}
                            <a href={adminLink(product.id)}>Admin</a>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section id="operations" style={{ marginTop: 40 }}>
          <div className="panel-head" style={{ alignItems: "flex-start" }}>
            <div>
              <h2>MyLittleBA operations</h2>
              <p className="small muted" style={{ margin: 0 }}>
                External uptime checks and daily offsite backups for MyLittleBA.
                Results are reported by GitHub Actions into the same deployment
                and shown in MyLittleBA&apos;s admin System panel.
              </p>
            </div>
            <a className="small" href={ssoLink("MyLittleBA", "/admin#system")}>
              Open admin System
            </a>
          </div>
          <div className="panel" style={{ marginTop: 14 }}>
            <div className="panel-body">
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                  gap: 28,
                }}
              >
                <OpsCard
                  title="External uptime monitor"
                  description="GitHub Actions checks /api/health every 15 minutes; a failed check fails the workflow and alerts the repo admin."
                  status={ops.uptime}
                  workflowUrl={BATON_UPTIME_WORKFLOW}
                  adminUrl={ssoLink("MyLittleBA", "/admin#system")}
                />
                <OpsCard
                  title="Daily offsite backup"
                  description="The GitHub Actions backup workflow downloads the logical backup daily, verifies its SHA-256 and stores it as a private release asset for 90 days."
                  status={ops.backup}
                  workflowUrl={BATON_BACKUP_WORKFLOW}
                  adminUrl={ssoLink("MyLittleBA", "/admin#system")}
                />
              </div>
              <p className="small muted" style={{ marginTop: 16, marginBottom: 0 }}>
                Backup source: <code>IviweMalotana/mylittleba-backups</code>{" "}
                (private). Workflows:{" "}
                <code>ops-uptime.yml</code> and <code>ops-backup.yml</code> in{" "}<code>IviweMalotana/mylittleba</code>.
                {ops.restoreDrill.lastOkAt && (
                  <>
                    {" "}Last restore drill reported{" "}
                    {new Date(ops.restoreDrill.lastOkAt).toLocaleString("en-ZA")}.
                  </>
                )}
              </p>
            </div>
          </div>
        </section>

        <section style={{ marginTop: 40 }}>
          <div className="panel-head">
            <h2>Per product</h2>
            <span className="small muted">
              Every figure each product reports, unaggregated.
            </span>
          </div>
          {products.map((product) => (
            <ProductPanel
              key={product.id}
              product={product}
              row={byProduct.get(product.id)}
            />
          ))}
          <p className="small muted" style={{ marginTop: 16 }}>
            Refresh pulls a new snapshot from every product. Until a product
            answers, its row shows the last stored capture rather than blocking
            the page. The scheduled job calls{" "}
            <code>/api/console/snapshot</code>.
          </p>
        </section>
      </main>
    </div>
  );
}
