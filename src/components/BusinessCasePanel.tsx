"use client";

import { useFormState, useFormStatus } from "react-dom";
import {
  generateBusinessCaseAction,
  saveBusinessCaseAction,
  type ArtefactState,
} from "@/app/actions/artefacts";
import type { BusinessCasePayload } from "@/lib/artefacts";

function SaveButton({ label = "Save business case" }: { label?: string }) {
  const { pending } = useFormStatus();
  return (
    <button className="btn small" type="submit" disabled={pending}>
      {pending ? "Saving…" : label}
    </button>
  );
}

export function BusinessCasePanel({
  requestId,
  payload,
  model,
  updatedAt,
  canManage,
}: {
  requestId: string;
  payload: BusinessCasePayload | null;
  model: string | null;
  updatedAt: string | null;
  canManage: boolean;
}) {
  const [state, action] = useFormState<ArtefactState, FormData>(
    saveBusinessCaseAction,
    undefined
  );

  const optionsText = (payload?.options ?? [])
    .map((option) =>
      [
        option.name,
        option.cost,
        option.benefit,
        option.risk,
        option.recommended ? "yes" : "no",
      ].join(" | ")
    )
    .join("\n");

  return (
    <div className="card">
      <div className="row">
        <h3 style={{ margin: 0 }}>Business case</h3>
        <div className="spacer" />
        {payload && <span className="badge ok">{model ?? "deterministic"}</span>}
        {updatedAt && <span className="small muted">Updated {updatedAt}</span>}
      </div>
      <p className="small muted" style={{ marginTop: 4 }}>
        The problem, the options (including doing nothing), the recommendation and
        the measures that prove it worked. Costs stay qualitative until finance
        supplies figures.
      </p>

      {!payload ? (
        canManage ? (
          <form action={generateBusinessCaseAction}>
            <input type="hidden" name="requestId" value={requestId} />
            <button className="btn small" type="submit">
              Generate business case
            </button>
          </form>
        ) : (
          <p className="small muted" style={{ marginBottom: 0 }}>
            No business case yet. A delivery role can generate one.
          </p>
        )
      ) : (
        <>
          <section style={{ marginTop: 10 }}>
            <h4>Problem</h4>
            <p style={{ whiteSpace: "pre-wrap" }}>{payload.problem}</p>
          </section>

          <section style={{ marginTop: 12 }}>
            <h4>Options</h4>
            <div style={{ overflowX: "auto" }}>
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>Option</th>
                    <th>Cost</th>
                    <th>Benefit</th>
                    <th>Risk</th>
                  </tr>
                </thead>
                <tbody>
                  {payload.options.map((option) => (
                    <tr key={option.name}>
                      <td className="small">
                        <strong>{option.name}</strong>
                        {option.recommended && (
                          <>
                            {" "}
                            <span className="badge status">recommended</span>
                          </>
                        )}
                        {option.description && (
                          <div className="muted">{option.description}</div>
                        )}
                      </td>
                      <td className="small">{option.cost || "—"}</td>
                      <td className="small">{option.benefit || "—"}</td>
                      <td className="small">{option.risk || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section style={{ marginTop: 12 }}>
            <h4>Recommendation</h4>
            <p style={{ whiteSpace: "pre-wrap" }}>{payload.recommendation}</p>
          </section>

          <div className="row" style={{ alignItems: "flex-start", gap: 24, flexWrap: "wrap" }}>
            <section style={{ flex: 1, minWidth: 220 }}>
              <h4>Benefits</h4>
              <ul className="small">
                {payload.benefits.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </section>
            <section style={{ flex: 1, minWidth: 220 }}>
              <h4>Risks</h4>
              <ul className="small">
                {payload.risks.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </section>
            <section style={{ flex: 1, minWidth: 220 }}>
              <h4>Success measures</h4>
              <ul className="small">
                {payload.successMeasures.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </section>
          </div>

          {payload.assumptions.length > 0 && (
            <section style={{ marginTop: 8 }}>
              <h4>Assumptions</h4>
              <ul className="small">
                {payload.assumptions.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </section>
          )}

          {canManage && (
            <details style={{ marginTop: 12 }}>
              <summary className="small" style={{ cursor: "pointer" }}>
                Edit business case
              </summary>
              <form action={action} className="stack" style={{ marginTop: 8 }}>
                <input type="hidden" name="requestId" value={requestId} />
                <label htmlFor="bc-problem">Problem</label>
                <textarea
                  id="bc-problem"
                  name="problem"
                  defaultValue={payload.problem}
                  style={{ minHeight: 100 }}
                />
                <label htmlFor="bc-options">
                  Options — one per line: name | cost | benefit | risk | yes/no
                </label>
                <textarea
                  id="bc-options"
                  name="options"
                  defaultValue={optionsText}
                  className="mono small"
                  style={{ minHeight: 130 }}
                />
                <label htmlFor="bc-recommendation">Recommendation</label>
                <textarea
                  id="bc-recommendation"
                  name="recommendation"
                  defaultValue={payload.recommendation}
                  style={{ minHeight: 80 }}
                />
                <label htmlFor="bc-benefits">Benefits (one per line)</label>
                <textarea
                  id="bc-benefits"
                  name="benefits"
                  defaultValue={payload.benefits.join("\n")}
                  style={{ minHeight: 70 }}
                />
                <label htmlFor="bc-risks">Risks (one per line)</label>
                <textarea
                  id="bc-risks"
                  name="risks"
                  defaultValue={payload.risks.join("\n")}
                  style={{ minHeight: 70 }}
                />
                <label htmlFor="bc-measures">Success measures (one per line)</label>
                <textarea
                  id="bc-measures"
                  name="successMeasures"
                  defaultValue={payload.successMeasures.join("\n")}
                  style={{ minHeight: 70 }}
                />
                <label htmlFor="bc-assumptions">Assumptions (one per line)</label>
                <textarea
                  id="bc-assumptions"
                  name="assumptions"
                  defaultValue={payload.assumptions.join("\n")}
                  style={{ minHeight: 60 }}
                />
                {state?.error && <div className="error">{state.error}</div>}
                {state?.saved && <span className="badge ok">Saved</span>}
                <div className="row" style={{ gap: 8 }}>
                  <SaveButton />
                </div>
              </form>
            </details>
          )}

          {canManage && (
            <form action={generateBusinessCaseAction} style={{ marginTop: 10 }}>
              <input type="hidden" name="requestId" value={requestId} />
              <button className="btn secondary small" type="submit">
                Regenerate
              </button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
