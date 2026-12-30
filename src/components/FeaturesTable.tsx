"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { savePrioritisationAction } from "@/app/actions/ba-workspace";

export interface FeatureOutputLink {
  kind: string;
  label: string;
  href: string;
  available: boolean;
}

export interface FeatureRow {
  id: string;
  title: string;
  description: string;
  status: string;
  statusLabel: string;
  decision: string;
  value: number;
  risk: number;
  confidence: number;
  score: number | null;
  rationale: string;
  dependencies: string[];
  updatedAt: string;
  createdAt: string;
  outputs: FeatureOutputLink[];
  outputCount: number;
  pr: { number: number; url: string; title: string } | null;
  checksPassed: number;
  checksTotal: number;
}

const DECISION_LABEL: Record<string, string> = {
  NOW: "NOW",
  NEXT: "NEXT",
  LATER: "LATER",
  NO: "NO",
  REVIEW: "Needs review",
};

const DECISION_RANK: Record<string, number> = {
  NOW: 0,
  NEXT: 1,
  LATER: 2,
  NO: 3,
  REVIEW: 4,
};

type SortKey = "title" | "decision" | "score" | "status" | "updated";

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function decisionTone(decision: string): string {
  if (decision === "NOW") return " ok";
  if (decision === "NO") return " bug";
  if (decision === "NEXT" || decision === "LATER") return " status";
  return "";
}

export function FeaturesTable({
  rows,
  canManage,
}: {
  rows: FeatureRow[];
  canManage: boolean;
}) {
  const [decisionFilter, setDecisionFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({
    key: "updated",
    dir: "desc",
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const statuses = useMemo(
    () => Array.from(new Set(rows.map((row) => row.statusLabel))).sort(),
    [rows]
  );

  const decisionCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: rows.length };
    for (const row of rows) {
      counts[row.decision] = (counts[row.decision] ?? 0) + 1;
    }
    return counts;
  }, [rows]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows.filter((row) => {
      if (decisionFilter !== "ALL" && row.decision !== decisionFilter) return false;
      if (statusFilter !== "ALL" && row.statusLabel !== statusFilter) return false;
      if (q && !row.title.toLowerCase().includes(q) && !row.description.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sort.key === "title") cmp = a.title.localeCompare(b.title);
      else if (sort.key === "decision")
        cmp = (DECISION_RANK[a.decision] ?? 9) - (DECISION_RANK[b.decision] ?? 9);
      else if (sort.key === "score") cmp = (a.score ?? -1) - (b.score ?? -1);
      else if (sort.key === "status") cmp = a.statusLabel.localeCompare(b.statusLabel);
      else cmp = new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
      if (cmp === 0) cmp = a.title.localeCompare(b.title);
      return cmp * dir;
    });
  }, [rows, decisionFilter, statusFilter, query, sort]);

  const selected = selectedId ? rows.find((row) => row.id === selectedId) ?? null : null;

  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedId(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selected]);

  function toggleSort(key: SortKey) {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { key, dir: key === "title" || key === "status" ? "asc" : key === "decision" ? "asc" : "desc" }
    );
  }

  function sortIndicator(key: SortKey): string {
    if (sort.key !== key) return "";
    return sort.dir === "asc" ? " ↑" : " ↓";
  }

  const decisionTabs = ["ALL", "NOW", "NEXT", "LATER", "NO", "REVIEW"];

  return (
    <div className="ft-wrap">
      <div className="ft-toolbar">
        <div className="ft-tabs" role="tablist" aria-label="Priority filter">
          {decisionTabs.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={decisionFilter === key}
              className={`ft-tab${decisionFilter === key ? " active" : ""}`}
              onClick={() => setDecisionFilter(key)}
            >
              {key === "ALL" ? "All" : DECISION_LABEL[key]}
              <span className="ft-tab-count">{decisionCounts[key] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="ft-filters">
          <input
            type="search"
            className="form-input ft-search"
            placeholder="Search features…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search features"
          />
          <select
            className="form-input ft-status-filter"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            aria-label="Filter by status"
          >
            <option value="ALL">All statuses</option>
            {statuses.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="ft-empty">
          {rows.length === 0 ? "No features yet." : "No features match these filters."}
        </div>
      ) : (
        <div className="ft-table-wrap">
          <table className="ft-table">
            <thead>
              <tr>
                <th>
                  <button type="button" className="ft-th" onClick={() => toggleSort("title")}>
                    Feature{sortIndicator("title")}
                  </button>
                </th>
                <th>
                  <button type="button" className="ft-th" onClick={() => toggleSort("decision")}>
                    Priority{sortIndicator("decision")}
                  </button>
                </th>
                <th>
                  <button type="button" className="ft-th" onClick={() => toggleSort("status")}>
                    Status{sortIndicator("status")}
                  </button>
                </th>
                <th>
                  <button type="button" className="ft-th" onClick={() => toggleSort("score")}>
                    Score{sortIndicator("score")}
                  </button>
                </th>
                <th>Outputs</th>
                <th>
                  <button type="button" className="ft-th" onClick={() => toggleSort("updated")}>
                    Updated{sortIndicator("updated")}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr
                  key={row.id}
                  className="ft-row"
                  tabIndex={0}
                  onClick={() => setSelectedId(row.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setSelectedId(row.id);
                    }
                  }}
                >
                  <td className="ft-feature-cell">
                    <span className="ft-feature-title">{row.title}</span>
                  </td>
                  <td className="ft-col-priority">
                    <span className={`badge${decisionTone(row.decision)}`}>
                      {DECISION_LABEL[row.decision] ?? row.decision}
                    </span>
                  </td>
                  <td className="ft-col-status">
                    <span className="badge">{row.statusLabel}</span>
                  </td>
                  <td className="ft-num ft-col-score">{row.score ?? "-"}</td>
                  <td className="ft-num ft-col-outputs">{row.outputCount}</td>
                  <td className="ft-date">{formatDate(row.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <div className="ft-modal-backdrop" onClick={() => setSelectedId(null)}>
          <div
            className="ft-modal"
            role="dialog"
            aria-modal="true"
            aria-label={selected.title}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="ft-modal-head">
              <div className="ft-modal-title-wrap">
                <div className="ft-modal-badges">
                  <span className={`badge${decisionTone(selected.decision)}`}>
                    {DECISION_LABEL[selected.decision] ?? selected.decision}
                  </span>
                  <span className="badge">{selected.statusLabel}</span>
                  {selected.score !== null && (
                    <span className="badge status">Score {selected.score}</span>
                  )}
                </div>
                <h2>{selected.title}</h2>
              </div>
              <button
                type="button"
                className="ft-modal-close"
                aria-label="Close"
                onClick={() => setSelectedId(null)}
              >
                ×
              </button>
            </div>

            <div className="ft-modal-body">
              {selected.description && (
                <p className="ft-modal-desc">{selected.description}</p>
              )}

              <div className="ft-modal-meta">
                <div>
                  <span>Updated</span>
                  <strong>{formatDate(selected.updatedAt)}</strong>
                </div>
                <div>
                  <span>Created</span>
                  <strong>{formatDate(selected.createdAt)}</strong>
                </div>
                <div>
                  <span>Outputs</span>
                  <strong>{selected.outputCount}</strong>
                </div>
                <div>
                  <span>QA checks</span>
                  <strong>
                    {selected.checksTotal > 0
                      ? `${selected.checksPassed}/${selected.checksTotal} passed`
                      : "—"}
                  </strong>
                </div>
              </div>

              {(selected.pr || selected.rationale || selected.dependencies.length > 0) && (
                <div className="ft-modal-notes">
                  {selected.pr && (
                    <p>
                      PR:{" "}
                      <a href={selected.pr.url} target="_blank" rel="noreferrer">
                        #{selected.pr.number} {selected.pr.title}
                      </a>
                    </p>
                  )}
                  {selected.rationale && <p>{selected.rationale}</p>}
                  {selected.dependencies.length > 0 && (
                    <p className="muted">
                      Depends on: {selected.dependencies.join(" · ")}
                    </p>
                  )}
                </div>
              )}

              <div className="ft-modal-section">
                <p className="ft-modal-label">Outputs</p>
                <div className="ws-chat-pills">
                  {selected.outputs.map((item) =>
                    item.available ? (
                      <Link key={item.kind} href={item.href} className="ws-output-pill">
                        {item.label}
                      </Link>
                    ) : (
                      <span key={item.kind} className="ws-output-pill disabled" aria-disabled="true">
                        {item.label}
                      </span>
                    )
                  )}
                </div>
              </div>

              {canManage && (
                <form action={savePrioritisationAction} className="ft-priority-form">
                  <input type="hidden" name="requestId" value={selected.id} />
                  <p className="ft-modal-label">Priority</p>
                  <div className="ft-priority-row">
                    <label>
                      Decision
                      <select name="decision" defaultValue={selected.decision} key={`${selected.id}-${selected.decision}`}>
                        <option value="REVIEW">Needs review</option>
                        <option value="NOW">NOW</option>
                        <option value="NEXT">NEXT</option>
                        <option value="LATER">LATER</option>
                        <option value="NO">NO</option>
                      </select>
                    </label>
                    <label>
                      Value
                      <input type="number" name="value" min={1} max={5} defaultValue={selected.value} key={`v-${selected.id}-${selected.value}`} />
                    </label>
                    <label>
                      Risk
                      <input type="number" name="risk" min={1} max={5} defaultValue={selected.risk} key={`r-${selected.id}-${selected.risk}`} />
                    </label>
                    <label>
                      Confidence
                      <input type="number" name="confidence" min={1} max={5} defaultValue={selected.confidence} key={`c-${selected.id}-${selected.confidence}`} />
                    </label>
                  </div>
                  <label>
                    Rationale
                    <textarea name="rationale" rows={2} defaultValue={selected.rationale} key={`rat-${selected.id}-${selected.rationale}`} />
                  </label>
                  <label>
                    Dependencies (one per line)
                    <textarea name="dependencies" rows={2} defaultValue={selected.dependencies.join("\n")} key={`dep-${selected.id}-${selected.dependencies.join(",")}`} />
                  </label>
                  <div className="ft-modal-actions">
                    <button className="btn small" type="submit">
                      Save priority
                    </button>
                    <Link href={`/dashboard?feature=${selected.id}`} className="btn secondary small">
                      Open chat
                    </Link>
                  </div>
                </form>
              )}
              {!canManage && (
                <div className="ft-modal-actions">
                  <Link href={`/dashboard?feature=${selected.id}`} className="btn small">
                    Open chat
                  </Link>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
