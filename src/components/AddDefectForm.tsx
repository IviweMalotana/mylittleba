"use client";

import { useFormState, useFormStatus } from "react-dom";
import { addDefectAction, type ArtefactState } from "@/app/actions/artefacts";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <button className="btn small" type="submit" disabled={pending}>
      {pending ? "Logging…" : "Log defect"}
    </button>
  );
}

export function AddDefectForm({ requestId }: { requestId: string }) {
  const [state, action] = useFormState<ArtefactState, FormData>(
    addDefectAction,
    undefined
  );

  return (
    <details style={{ marginTop: 10 }}>
      <summary className="small" style={{ cursor: "pointer" }}>
        Log a defect
      </summary>
      <form action={action} className="stack" style={{ marginTop: 8 }}>
        <input type="hidden" name="requestId" value={requestId} />
        <label htmlFor="defect-title">Title</label>
        <input
          id="defect-title"
          name="title"
          placeholder="Checkout total is wrong when a discount applies"
          required
          minLength={3}
        />
        <label htmlFor="defect-severity">Severity</label>
        <select id="defect-severity" name="severity" defaultValue="medium">
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="critical">Critical</option>
        </select>
        <label htmlFor="defect-steps">Steps to reproduce</label>
        <textarea id="defect-steps" name="steps" style={{ minHeight: 70 }} />
        <label htmlFor="defect-expected">Expected</label>
        <input id="defect-expected" name="expected" />
        <label htmlFor="defect-actual">Actual</label>
        <input id="defect-actual" name="actual" />
        <label htmlFor="defect-owner">Owner (optional)</label>
        <input id="defect-owner" name="ownerName" />
        {state?.error && <div className="error">{state.error}</div>}
        {state?.saved && <span className="badge ok">Logged</span>}
        <div>
          <Submit />
        </div>
      </form>
    </details>
  );
}
