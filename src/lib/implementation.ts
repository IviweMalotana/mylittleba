/**
 * GitHub PR review status for the Implement flow. Kept small and defensive:
 * the UI treats any GitHub error as "unknown" rather than blocking the page.
 */

export interface PrReviewState {
  label: string;
  state: "waiting" | "approved" | "changes_requested" | "merged" | "closed" | "draft" | "unknown";
}

export async function getPrReviewState(
  token: string | null,
  repo: string | null | undefined,
  prNumber: number | null | undefined
): Promise<PrReviewState> {
  if (!token || !repo || !prNumber) return { label: "Waiting for PR review", state: "waiting" };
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
    if (!prRes.ok) return { label: "Waiting for PR review", state: "unknown" };
    const pr = (await prRes.json()) as {
      state?: string;
      draft?: boolean;
      merged_at?: string | null;
    };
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
        submitted_at?: string;
      }>;
      const latest = new Map<string, string>();
      for (const review of reviews) {
        const user = review.user?.login ?? "unknown";
        const state = String(review.state ?? "").toUpperCase();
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
  } catch {
    return { label: "Waiting for PR review", state: "unknown" };
  }
}
