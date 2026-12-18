import { db } from "./db";

export interface BugFinding {
  id: string;
  title: string;
  severity: string;
  source: string;
  detail: string;
  fixTitle: string;
  fixDescription: string;
}

/** Check deployment, preview, sync, and UAT defects for the workspace. */
export async function scanWorkspaceBugs(companyId: string): Promise<BugFinding[]> {
  const bugs: BugFinding[] = [];

  try {
    const rows = await db.workspaceOutput.findMany({
      where: { companyId },
      select: { kind: true, status: true, error: true },
    });
    for (const row of rows) {
      if (row.status === "error" && row.error) {
        const name = row.kind.replace(/^sync_/, "");
        bugs.push({
          id: `sync-${row.kind}`,
          title: `${name} sync failed`,
          severity: "high",
          source: "Deployment / sync",
          detail: row.error,
          fixTitle: `Fix ${name} sync failure`,
          fixDescription: `The ${name} sync failed with: ${row.error}. Please investigate and fix.`,
        });
      }
    }
  } catch {
    // ignore query errors
  }

  try {
    const defects = await db.defect.findMany({
      where: {
        request: { companyId },
        status: { in: ["open", "in_progress"] },
      },
      orderBy: { createdAt: "desc" },
      take: 25,
      select: {
        id: true,
        title: true,
        severity: true,
        status: true,
        steps: true,
        expected: true,
        actual: true,
      },
    });
    for (const defect of defects) {
      bugs.push({
        id: `defect-${defect.id}`,
        title: defect.title,
        severity: defect.severity,
        source: `UAT defect - ${defect.status}`,
        detail: [
          defect.steps,
          defect.expected && `Expected: ${defect.expected}`,
          defect.actual && `Actual: ${defect.actual}`,
        ]
          .filter(Boolean)
          .join("\n"),
        fixTitle: `Fix bug: ${defect.title}`,
        fixDescription: `${defect.actual || defect.title}\n\nSteps: ${defect.steps || "n/a"}\nExpected: ${defect.expected || "n/a"}`,
      });
    }
  } catch {
    // ignore
  }

  const company = await db.company
    .findUnique({
      where: { id: companyId },
      select: { appBaseUrl: true },
    })
    .catch(() => null);
  const previewUrl = company?.appBaseUrl ?? null;
  if (!previewUrl) {
    bugs.push({
      id: "preview-missing",
      title: "Live preview app is not configured",
      severity: "medium",
      source: "Deployment",
      detail:
        "Design sync cannot capture real screens without a hosted preview URL and demo account.",
      fixTitle: "Configure live preview app",
      fixDescription:
        "Set up a hosted preview app URL and demo account for this workspace so Design sync can crawl the real app.",
    });
  } else {
    try {
      const res = await fetch(previewUrl, {
        method: "HEAD",
        redirect: "follow",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok && res.status >= 400) {
        bugs.push({
          id: "preview-unreachable",
          title: `Preview app returned HTTP ${res.status}`,
          severity: "high",
          source: "Deployment",
          detail: `${previewUrl} responded with ${res.status}. Users cannot open the live prototype.`,
          fixTitle: "Fix preview app deployment",
          fixDescription: `The preview app at ${previewUrl} is returning HTTP ${res.status}. Please restore it.`,
        });
      }
      const frame = res.headers.get("x-frame-options") ?? "";
      const csp = res.headers.get("content-security-policy") ?? "";
      if (/deny/i.test(frame) || /frame-ancestors\s+'none'/i.test(csp)) {
        bugs.push({
          id: "preview-frame-blocked",
          title: "Preview app blocks embedding",
          severity: "low",
          source: "UX / deployment",
          detail:
            "The preview sends X-Frame-Options DENY or frame-ancestors 'none', so it can only open as a separate link.",
          fixTitle: "Allow preview app to be embedded",
          fixDescription:
            "Update response headers so the rebuilt preview app can be framed inside MyLittleBA while still blocking third-party origins.",
        });
      }
    } catch {
      bugs.push({
        id: "preview-down",
        title: "Preview app is unreachable",
        severity: "high",
        source: "Deployment",
        detail: `${previewUrl} did not respond within 5 seconds.`,
        fixTitle: "Fix unreachable preview app",
        fixDescription: `The preview app at ${previewUrl} is unreachable. Please check the deployment.`,
      });
    }
  }

  return bugs;
}
