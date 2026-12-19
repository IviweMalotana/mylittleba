import Link from "next/link";
import { requireUser } from "@/lib/guards";
import { db } from "@/lib/db";
import { isActive, statusLabel } from "@/lib/pipeline-view";
import { AutoRefresh } from "@/components/AutoRefresh";

export const dynamic = "force-dynamic";

export default async function RequestsPage() {
  const user = await requireUser();
  const requests = await db.request.findMany({
    where: { companyId: user.companyId },
    orderBy: { createdAt: "desc" },
    include: {
      createdBy: { select: { name: true, email: true } },
      pullReq: { select: { url: true } },
    },
  });

  const anyActive = requests.some((r) => isActive(r.status));

  return (
    <div>
      {anyActive && <AutoRefresh />}

      <header className="page-head">
        <div>
          <Link
            href="/dashboard"
            className="small muted"
            style={{ display: "inline-block", marginBottom: 10 }}
          >
            ← Workspace
          </Link>
          <h1>Requests</h1>
        </div>
        <Link href="/requests/new" className="btn">
          New request
        </Link>
      </header>

      {requests.length === 0 ? (
        <p className="muted">No requests.</p>
      ) : (
        <div className="card">
          <table>
            <thead>
              <tr>
                <th>Request</th>
                <th>Status</th>
                <th>Filed by</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/requests/${r.id}`}>{r.title}</Link>
                  </td>
                  <td>
                    <span className="badge status">{statusLabel(r.status)}</span>
                  </td>
                  <td className="small muted">
                    {r.createdBy.name ?? r.createdBy.email}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
