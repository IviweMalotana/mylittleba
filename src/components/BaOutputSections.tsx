import {
  generateBaWorkspaceAction,
  updateBaItemAction,
} from "@/app/actions/ba-workspace";
import type { BaWorkspacePayload } from "@/lib/ba-workspace";

function titleCase(value: string): string {
  return value
    .replace(/_/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function GenerateBaPlanButton({
  requestId,
  hasPlan,
  returnKind,
}: {
  requestId: string;
  hasPlan: boolean;
  returnKind: string;
}) {
  return (
    <form action={generateBaWorkspaceAction}>
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="returnKind" value={returnKind} />
      <button className="btn secondary small" type="submit">
        {hasPlan ? "Regenerate BA plan" : "Generate BA plan"}
      </button>
    </form>
  );
}

export function MeasurementSection({
  requestId,
  plan,
  canManage,
}: {
  requestId: string;
  plan: BaWorkspacePayload | null;
  canManage: boolean;
}) {
  if (!plan) {
    return (
      <div className="ba-empty">
        <strong>No measurement plan yet.</strong>
        <p>Generate the BA plan from the confirmed brief and request context.</p>
      </div>
    );
  }
  return (
    <div className="stack" style={{ gap: 12 }}>
      {plan.measurement.map((metric, index) => (
        <div key={`${metric.metric}-${index}`} className="ba-item">
          <div className="ba-item-head">
            <strong>{metric.metric}</strong>
            <span className="badge">{titleCase(metric.status)}</span>
          </div>
          <div className="ba-meta-grid">
            <div><span>Baseline</span>{metric.baseline || "—"}</div>
            <div><span>Target</span>{metric.target || "—"}</div>
            <div><span>Current</span>{metric.current || "—"}</div>
            <div><span>Source</span>{metric.source || "—"}</div>
            <div><span>Owner</span>{metric.owner || "—"}</div>
            <div><span>Review date</span>{metric.reviewDate || "—"}</div>
          </div>
          {canManage && (
            <form action={updateBaItemAction} className="ba-inline-form">
              <input type="hidden" name="requestId" value={requestId} />
              <input type="hidden" name="section" value="measurement" />
              <input type="hidden" name="index" value={index} />
              <input className="form-input" name="current" defaultValue={metric.current} placeholder="Current value / evidence" aria-label={`Current value for ${metric.metric}`} />
              <input className="form-input" name="owner" defaultValue={metric.owner} placeholder="Owner" aria-label={`Owner for ${metric.metric}`} />
              <select name="status" defaultValue={metric.status}>
                <option value="planned">Planned</option>
                <option value="measuring">Measuring</option>
                <option value="on_track">On track</option>
                <option value="off_track">Off track</option>
                <option value="achieved">Achieved</option>
              </select>
              <button className="btn secondary small" type="submit">Update</button>
            </form>
          )}
        </div>
      ))}
    </div>
  );
}

export function ComplianceSection({
  requestId,
  plan,
  canManage,
}: {
  requestId: string;
  plan: BaWorkspacePayload | null;
  canManage: boolean;
}) {
  if (!plan) {
    return (
      <div className="ba-empty">
        <strong>No compliance checklist yet.</strong>
        <p>Generate the BA plan to create legal, privacy, accessibility, operational, financial and safety checks.</p>
      </div>
    );
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      {plan.compliance.map((item, index) => (
        <div key={`${item.area}-${index}`} className="ba-item">
          <div className="ba-item-head">
            <strong>{item.area}</strong>
            <span className={`badge${item.status === "cleared" ? " ok" : item.status === "risk" ? " bug" : ""}`}>
              {titleCase(item.status)}
            </span>
          </div>
          <p className="small muted" style={{ margin: "4px 0 0" }}>{item.requirement}</p>
          {(item.owner || item.evidence || item.notes) && (
            <div className="ba-meta-grid">
              <div><span>Owner</span>{item.owner || "—"}</div>
              <div><span>Evidence</span>{item.evidence || "—"}</div>
              <div><span>Notes</span>{item.notes || "—"}</div>
            </div>
          )}
          {canManage && (
            <form action={updateBaItemAction} className="ba-inline-form">
              <input type="hidden" name="requestId" value={requestId} />
              <input type="hidden" name="section" value="compliance" />
              <input type="hidden" name="index" value={index} />
              <select name="status" defaultValue={item.status}>
                <option value="not_assessed">Not assessed</option>
                <option value="in_review">In review</option>
                <option value="cleared">Cleared</option>
                <option value="risk">Risk</option>
                <option value="not_applicable">Not applicable</option>
              </select>
              <input className="form-input" name="owner" defaultValue={item.owner} placeholder="Accountable owner" aria-label={`Owner for ${item.area}`} />
              <input className="form-input" name="evidence" defaultValue={item.evidence} placeholder="Evidence / reference" aria-label={`Evidence for ${item.area}`} />
              <button className="btn secondary small" type="submit">Update</button>
            </form>
          )}
        </div>
      ))}
    </div>
  );
}

export function AdoptionSection({
  requestId,
  plan,
  canManage,
}: {
  requestId: string;
  plan: BaWorkspacePayload | null;
  canManage: boolean;
}) {
  if (!plan) {
    return (
      <div className="ba-empty">
        <strong>No adoption plan yet.</strong>
        <p>Generate the BA plan to map affected audiences, communications and training.</p>
      </div>
    );
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      {plan.adoption.map((item, index) => (
        <div key={`${item.audience}-${index}`} className="ba-item">
          <div className="ba-item-head">
            <strong>{item.audience}</strong>
            <span className={`badge${item.status === "complete" ? " ok" : ""}`}>{titleCase(item.status)}</span>
          </div>
          <div className="ba-meta-grid">
            <div><span>Impact</span>{item.impact || "—"}</div>
            <div><span>Channel</span>{item.channel || "—"}</div>
            <div><span>Training</span>{item.trainingPlan || "—"}</div>
            <div><span>Owner</span>{item.owner || "—"}</div>
          </div>
          {canManage && (
            <form action={updateBaItemAction} className="ba-inline-form">
              <input type="hidden" name="requestId" value={requestId} />
              <input type="hidden" name="section" value="adoption" />
              <input type="hidden" name="index" value={index} />
              <select name="status" defaultValue={item.status}>
                <option value="planned">Planned</option>
                <option value="in_progress">In progress</option>
                <option value="complete">Complete</option>
              </select>
              <input className="form-input" name="owner" defaultValue={item.owner} placeholder="Owner" aria-label={`Owner for ${item.audience}`} />
              <input className="form-input" name="channel" defaultValue={item.channel} placeholder="Channel" aria-label={`Channel for ${item.audience}`} />
              <button className="btn secondary small" type="submit">Update</button>
            </form>
          )}
        </div>
      ))}
    </div>
  );
}

export function SystemsSection({
  requestId,
  plan,
  canManage,
}: {
  requestId: string;
  plan: BaWorkspacePayload | null;
  canManage: boolean;
}) {
  if (!plan) {
    return (
      <div className="ba-empty">
        <strong>No system dependency map yet.</strong>
        <p>Generate the BA plan to map upstream and downstream systems, data and failure impact.</p>
      </div>
    );
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      {plan.systems.map((item, index) => (
        <div key={`${item.system}-${index}`} className="ba-item">
          <div className="ba-item-head">
            <strong>{item.system}</strong>
            <span className="badge">{titleCase(item.status)}</span>
          </div>
          <div className="ba-meta-grid">
            <div><span>Role in process</span>{item.role || "—"}</div>
            <div><span>Data exchanged</span>{item.dataExchanged || "—"}</div>
            <div><span>Owner</span>{item.owner || "—"}</div>
            <div><span>Failure impact</span>{item.failureImpact || "—"}</div>
          </div>
          {canManage && (
            <form action={updateBaItemAction} className="ba-inline-form">
              <input type="hidden" name="requestId" value={requestId} />
              <input type="hidden" name="section" value="systems" />
              <input type="hidden" name="index" value={index} />
              <select name="status" defaultValue={item.status}>
                <option value="existing">Existing</option>
                <option value="change_needed">Change needed</option>
                <option value="new">New</option>
                <option value="unknown">Unknown</option>
              </select>
              <input className="form-input" name="owner" defaultValue={item.owner} placeholder="Owner" aria-label={`Owner for ${item.system}`} />
              <input className="form-input" name="role" defaultValue={item.role} placeholder="Role in process" aria-label={`Role for ${item.system}`} />
              <button className="btn secondary small" type="submit">Update</button>
            </form>
          )}
        </div>
      ))}
    </div>
  );
}
