"use client";

import { useFormState, useFormStatus } from "react-dom";
import { createRelease, type ReleaseFormState } from "@/app/actions/releases";

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button className="btn" type="submit" disabled={pending}>
      {pending ? "Writing notes…" : "Create release"}
    </button>
  );
}

export interface ReleaseCandidate {
  id: string;
  title: string;
  projectName: string | null;
}

export function ReleaseForm({ candidates }: { candidates: ReleaseCandidate[] }) {
  const [state, action] = useFormState<ReleaseFormState, FormData>(
    createRelease,
    undefined
  );

  return (
    <form action={action} className="stack">
      <div className="grid cols-2">
        <label className="field">
          <span>Version</span>
          <input name="version" placeholder="2026.10.1" required />
        </label>
        <label className="field">
          <span>Summary (optional)</span>
          <input
            name="summary"
            placeholder="Saved cards, VAT fix and a safer expense export"
          />
        </label>
      </div>

      <div>
        <p className="small muted" style={{ marginBottom: 8 }}>
          Development-ready requests in this release
        </p>
        <div className="checklist">
          {candidates.map((candidate) => (
            <label key={candidate.id} className="check-item">
              <input type="checkbox" name="requestIds" value={candidate.id} />
              <span style={{ flex: 1 }}>
                {candidate.title}
                {candidate.projectName && (
                  <span className="check-desc" style={{ display: "block" }}>
                    {candidate.projectName}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
      </div>

      <p className="small muted">
        MyLittleBA drafts customer, technical and internal notes from each request&apos;s
        BRD and stories. Review the notes after creating the release.
      </p>

      {state?.error && <p className="error-text">{state.error}</p>}
      <div>
        <SubmitButton />
      </div>
    </form>
  );
}
