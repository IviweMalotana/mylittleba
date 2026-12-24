/**
 * GitHub PR review + CI check status for the Implement flow. Kept small and
 * defensive: the UI treats any GitHub error as "waiting/unknown" rather than
 * blocking the page.
 */

export type PrCheckState = "passing" | "failing" | "pending" | "none";

export interface PrChecksStatus {
  state: PrCheckState;
  label: string;
  total: number;
  failing: string[];
  pending: string[];
}

export interface PrReviewState {
  label: string;
  state: "waiting" | "approved" | "changes_requested" | "merged" | "closed" | "draft" | "unknown";
  checks: PrChecksStatus;
}

function noChecks(): PrChecksStatus {
  return { state: "none", label: "No PR checks reported", total: 0, failing: [], pending: [] };
}

const FAILING_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
  "startup_failure",
  "stale",
]);

export async function getPrReviewState(
  token: string | null,
  repo: string | null | undefined,
  prNumber: number | null | undefined
): Promise<PrReviewState> {
  if (!token || !repo || !prNumber) {
    return { label: "Waiting for PR review", state: "waiting", checks: noChecks() };
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "MyLittleBA",
  };
  try {
    const prRes = await fetch(`https://api.github.com/repos/${repo}/pulls/${prNumber}`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!prRes.ok) {
      return { label: "Waiting for PR review", state: "unknown", checks: noChecks() };
    }
    const pr = (await prRes.json()) as {
      state?: string;
      draft?: boolean;
      merged_at?: string | null;
      head?: { sha?: string };
    };

    // CI checks for the PR head commit. Combine GitHub Actions check-runs with
    // legacy commit statuses; failing wins over pending over passing.
    const checks = await fetchPrChecks(headers, repo, pr.head?.sha);

    const review = async (): Promise<{ label: string; state: PrReviewState["state"] }> => {
      if (pr.merged_at) return { label: "PR merged", state: "merged" };
      if (pr.state === "closed") return { label: "PR closed", state: "closed" };
      if (pr.draft) return { label: "PR draft — waiting for review", state: "draft" };
      const reviewsRes = await fetch(
        `https://api.github.com/repos/${repo}/pulls/${prNumber}/reviews?per_page=100`,
        { headers, cache: "no-store", signal: AbortSignal.timeout(6000) }
      );
      if (reviewsRes.ok) {
        const reviews = (await reviewsRes.json()) as Array<{
          state?: string;
          user?: { login?: string };
        }>;
        const latest = new Map<string, string>();
        for (const reviewItem of reviews) {
          const user = reviewItem.user?.login ?? "unknown";
          const state = String(reviewItem.state ?? "").toUpperCase();
          if (state === "APPROVED" || state === "CHANGES_REQUESTED" || state === "DISMISSED") {
            latest.set(user, state);
          }
        }
        const states = [...latest.values()];
        if (states.includes("CHANGES_REQUESTED")) {
          return { label: "Changes requested on PR", state: "changes_requested" };
        }
        if (states.includes("APPROVED")) return { label: "PR approved", state: "approved" };
      }
      return { label: "Waiting for PR review", state: "waiting" };
    };

    const reviewed = await review();
    return { ...reviewed, checks };
  } catch {
    return { label: "Waiting for PR review", state: "unknown", checks: noChecks() };
  }
}

async function fetchPrChecks(
  headers: Record<string, string>,
  repo: string,
  headSha: string | undefined
): Promise<PrChecksStatus> {
  if (!headSha) return noChecks();
  try {
    const [checksRes, statusRes] = await Promise.all([
      fetch(`https://api.github.com/repos/${repo}/commits/${headSha}/check-runs?per_page=100`, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      }),
      fetch(`https://api.github.com/repos/${repo}/commits/${headSha}/status`, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      }),
    ]);

    const failing: string[] = [];
    const pending: string[] = [];
    let total = 0;

    if (checksRes.ok) {
      const body = (await checksRes.json()) as {
        check_runs?: Array<{ name?: string; status?: string; conclusion?: string | null }>;
      };
      const runs = Array.isArray(body.check_runs) ? body.check_runs : [];
      total += runs.length;
      for (const run of runs) {
        const name = run.name || "check";
        if (run.status !== "completed") {
          pending.push(name);
        } else if (run.conclusion && FAILING_CONCLUSIONS.has(run.conclusion)) {
          failing.push(name);
        }
      }
    }

    if (statusRes.ok) {
      const status = (await statusRes.json()) as { state?: string; statuses?: unknown[] };
      if (status.state === "failure" || status.state === "error") {
        failing.push("commit status");
      } else if (status.state === "pending") {
        pending.push("commit status");
      }
      if (Array.isArray(status.statuses) && status.statuses.length > 0 && total === 0) {
        total = status.statuses.length;
      }
    }

    if (failing.length > 0) {
      return {
        state: "failing",
        label: `PR checks failing: ${failing.slice(0, 2).join(", ")}`,
        total,
        failing,
        pending,
      };
    }
    if (pending.length > 0) {
      return {
        state: "pending",
        label: `PR checks pending (${pending.length})`,
        total,
        failing,
        pending,
      };
    }
    if (total > 0) {
      return { state: "passing", label: `PR checks passing (${total})`, total, failing, pending };
    }
    return noChecks();
  } catch {
    return noChecks();
  }
}
