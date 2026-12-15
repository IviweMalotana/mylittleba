"use client";

import { useFormState, useFormStatus } from "react-dom";
import {
  generateChangePackAction,
  saveChangePackAction,
  type ArtefactState,
} from "@/app/actions/artefacts";
import type { ChangePackPayload } from "@/lib/artefacts";

function SaveButton() {
  const { pending } = useFormStatus();
  return (
    <button className="btn small" type="submit" disabled={pending}>
      {pending ? "Saving…" : "Save change pack"}
    </button>
  );
}

export function ChangePackPanel({
  requestId,
  payload,
  model,
  updatedAt,
  canManage,
}: {
  requestId: string;
  payload: ChangePackPayload | null;
  model: string | null;
  updatedAt: string | null;
  canManage: boolean;
}) {
  const [state, action] = useFormState<ArtefactState, FormData>(
    saveChangePackAction,
    undefined
  );

  const faqText = (payload?.faq ?? [])
    .map((item) => `${item.question} | ${item.answer}`)
    .join("\n");

  return (
    <div className="card">
      <div className="row">
        <h3 style={{ margin: 0 }}>Change and training pack</h3>
        <div className="spacer" />
        {payload && <span className="badge ok">{model ?? "deterministic"}</span>}
        {updatedAt && <span className="small muted">Updated {updatedAt}</span>}
      </div>
      <p className="small muted" style={{ marginTop: 4 }}>
        The people side of the change: a user guide, a training outline, an
        internal comms email and answers to the questions users will ask.
      </p>

      {!payload ? (
        canManage ? (
          <form action={generateChangePackAction}>
            <input type="hidden" name="requestId" value={requestId} />
            <button className="btn small" type="submit">
              Generate change pack
            </button>
          </form>
        ) : (
          <p className="small muted" style={{ marginBottom: 0 }}>
            No change pack yet. A delivery role can generate one.
          </p>
        )
      ) : (
        <>
          <p className="small muted" style={{ marginTop: 10 }}>
            <strong>Audience:</strong> {payload.audience || "Not specified"}
          </p>

          <details style={{ marginTop: 6 }}>
            <summary className="small" style={{ cursor: "pointer" }}>
              User guide
            </summary>
            <pre style={{ whiteSpace: "pre-wrap" }}>{payload.userGuide}</pre>
          </details>
          <details style={{ marginTop: 6 }}>
            <summary className="small" style={{ cursor: "pointer" }}>
              Training outline
            </summary>
            <pre style={{ whiteSpace: "pre-wrap" }}>{payload.trainingOutline}</pre>
          </details>
          <details style={{ marginTop: 6 }}>
            <summary className="small" style={{ cursor: "pointer" }}>
              Internal comms email
            </summary>
            <pre style={{ whiteSpace: "pre-wrap" }}>{payload.commsEmail}</pre>
          </details>
          <details style={{ marginTop: 6 }}>
            <summary className="small" style={{ cursor: "pointer" }}>
              FAQ ({payload.faq.length})
            </summary>
            <ul className="small">
              {payload.faq.map((item, index) => (
                <li key={index}>
                  <strong>{item.question}</strong>
                  <div className="muted">{item.answer}</div>
                </li>
              ))}
            </ul>
          </details>

          {canManage && (
            <details style={{ marginTop: 12 }}>
              <summary className="small" style={{ cursor: "pointer" }}>
                Edit change pack
              </summary>
              <form action={action} className="stack" style={{ marginTop: 8 }}>
                <input type="hidden" name="requestId" value={requestId} />
                <label htmlFor="cp-audience">Audience</label>
                <input id="cp-audience" name="audience" defaultValue={payload.audience} />
                <label htmlFor="cp-guide">User guide (markdown)</label>
                <textarea
                  id="cp-guide"
                  name="userGuide"
                  defaultValue={payload.userGuide}
                  className="mono small"
                  style={{ minHeight: 150 }}
                />
                <label htmlFor="cp-training">Training outline (markdown)</label>
                <textarea
                  id="cp-training"
                  name="trainingOutline"
                  defaultValue={payload.trainingOutline}
                  className="mono small"
                  style={{ minHeight: 150 }}
                />
                <label htmlFor="cp-comms">Internal comms email</label>
                <textarea
                  id="cp-comms"
                  name="commsEmail"
                  defaultValue={payload.commsEmail}
                  className="mono small"
                  style={{ minHeight: 120 }}
                />
                <label htmlFor="cp-faq">FAQ — one per line: question | answer</label>
                <textarea
                  id="cp-faq"
                  name="faq"
                  defaultValue={faqText}
                  className="mono small"
                  style={{ minHeight: 90 }}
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
            <form action={generateChangePackAction} style={{ marginTop: 10 }}>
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
