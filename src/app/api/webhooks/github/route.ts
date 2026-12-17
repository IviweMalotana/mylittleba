import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { getCompanyGithubToken } from "@/lib/github-token";
import { syncRequirementIndex } from "@/lib/requirements/store";
import { verifyGithubSignature } from "@/lib/webhook-signature";

/**
 * Inbound GitHub webhook.
 *
 * Setup: add a repo webhook pointing at `${APP_URL}/api/webhooks/github` with
 * content type `application/json` and the same secret as GITHUB_WEBHOOK_SECRET.
 *
 * Handled events:
 *  - push: re-sync the requirements index when the default branch moves.
 *  - pull_request (closed + merged): append a PipelineEvent noting the merge.
 * Everything else is acknowledged and ignored.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNATURE_HEADER = "x-hub-signature-256";

interface GitHubWebhookPayload {
  action?: string;
  ref?: string;
  repository?: {
    full_name?: string;
    default_branch?: string;
  };
  pull_request?: {
    number?: number;
    html_url?: string;
    title?: string;
    merged?: boolean;
    merged_at?: string | null;
    merge_commit_sha?: string | null;
    base?: {
      ref?: string;
      repo?: { full_name?: string };
    };
  };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = env.GITHUB_WEBHOOK_SECRET;
  if (!secret) {
    // Refuse rather than silently accept unauthenticated writes.
    return NextResponse.json(
      { error: "webhook_not_configured" },
      { status: 503 }
    );
  }

  // The signature covers the raw bytes; parse only after verification.
  const rawBody = Buffer.from(await req.arrayBuffer());
  const signature = req.headers.get(SIGNATURE_HEADER);
  if (!verifyGithubSignature(rawBody, signature, secret)) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  let payload: GitHubWebhookPayload;
  try {
    payload = JSON.parse(rawBody.toString("utf8")) as GitHubWebhookPayload;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const event = req.headers.get("x-github-event") ?? "unknown";

  // Replay and retry protection. GitHub sends a stable X-GitHub-Delivery id;
  // the insert is the atomic claim, so a duplicate delivery is acknowledged
  // without running the handler twice (no double sync, no double AI spend).
  const delivery = req.headers.get("x-github-delivery");
  if (delivery) {
    try {
      await db.webhookDelivery.create({
        data: {
          id: delivery.slice(0, 100),
          event: event.slice(0, 50),
          repo: (payload.repository?.full_name ?? "").slice(0, 200),
        },
      });
      await db.webhookDelivery
        .deleteMany({ where: { receivedAt: { lt: new Date(Date.now() - 7 * 24 * 3600_000) } } })
        .catch(() => undefined);
    } catch {
      return NextResponse.json(
        { ok: true, event, ignored: "duplicate_delivery" },
        { status: 202 }
      );
    }
  }

  try {
    switch (event) {
      case "ping":
        return NextResponse.json({ ok: true, event }, { status: 200 });
      case "push":
        return await handlePush(payload);
      case "pull_request":
        return await handlePullRequest(payload);
      default:
        return NextResponse.json(
          { ok: true, event, ignored: "unsupported_event" },
          { status: 202 }
        );
    }
  } catch (err) {
    console.error(`[github-webhook] ${event} handler failed`, err);
    return NextResponse.json({ error: "webhook_failed" }, { status: 500 });
  }
}

/** Default-branch push: refresh the requirements index for every matching company. */
async function handlePush(payload: GitHubWebhookPayload): Promise<NextResponse> {
  const repoFullName = payload.repository?.full_name ?? "";
  const defaultBranch = payload.repository?.default_branch ?? "";
  const ref = payload.ref ?? "";

  if (!repoFullName || !defaultBranch || !ref.startsWith("refs/heads/")) {
    return NextResponse.json(
      { ok: true, event: "push", ignored: "missing_repo_or_ref" },
      { status: 202 }
    );
  }

  const branch = ref.slice("refs/heads/".length);
  if (branch !== defaultBranch) {
    return NextResponse.json(
      { ok: true, event: "push", ignored: "not_default_branch", branch },
      { status: 202 }
    );
  }

  // Case-insensitive match against connected repos and the legacy default.
  const companies = await db.company.findMany({
    where: {
      OR: [{ githubDefaultRepo: { not: null } }, { repos: { some: {} } }],
    },
    select: {
      id: true,
      githubAccessToken: true,
      githubDefaultRepo: true,
      repos: { select: { fullName: true } },
    },
  });
  const target = repoFullName.toLowerCase();
  const matches = companies.filter(
    (c) =>
      (c.githubDefaultRepo ?? "").toLowerCase() === target ||
      c.repos.some((r) => r.fullName.toLowerCase() === target)
  );

  if (matches.length === 0) {
    return NextResponse.json(
      { ok: true, event: "push", matched: 0 },
      { status: 202 }
    );
  }

  type SyncResult = {
    id: string;
    synced: boolean;
    refreshQueued: boolean;
    error?: string;
  };

  // Sync matching companies in parallel; each failure is contained so one
  // company can't fail the webhook (GitHub would retry and re-sync everyone).
  const results = await Promise.all(
    matches.map(async (company): Promise<SyncResult> => {
      const token = await getCompanyGithubToken(company.id);
      if (!token) {
        console.warn(
          `[github-webhook] company ${company.id} matches ${repoFullName} but has no GitHub token`
        );
        return {
          id: company.id,
          synced: false,
          refreshQueued: false,
          error: "no GitHub token",
        };
      }

      // The design truth refreshes in the worker: the scan reads the tree and is
      // too slow to hold the webhook open. It only records a new version when
      // the code graph actually changed.
      let refreshQueued = false;
      try {
        const { enqueueDesignRefresh } = await import("@/lib/queue");
        await enqueueDesignRefresh(company.id, repoFullName);
        refreshQueued = true;
      } catch (err) {
        console.error(
          `[github-webhook] design refresh enqueue failed for company ${company.id}`,
          err
        );
      }

      try {
        const count = await syncRequirementIndex({
          companyId: company.id,
          repo: repoFullName,
          client: { token, repo: repoFullName },
          ref: defaultBranch,
        });
        console.info(
          `[github-webhook] synced ${count} requirements for company ${company.id} from ${repoFullName}@${defaultBranch}`
        );
        return { id: company.id, synced: true, refreshQueued };
      } catch (err) {
        console.error(
          `[github-webhook] requirement sync failed for company ${company.id}`,
          err
        );
        return {
          id: company.id,
          synced: false,
          refreshQueued,
          error: String(err instanceof Error ? err.message : err).slice(0, 200),
        };
      }
    })
  );

  const synced = results.filter((r) => r.synced).length;
  const refreshed = results.filter((r) => r.refreshQueued).length;
  const failures = results
    .filter((r) => !r.synced)
    .map((r) => `${r.id}: ${r.error ?? "unknown error"}`);

  return NextResponse.json(
    {
      ok: true,
      event: "push",
      repo: repoFullName,
      branch: defaultBranch,
      matched: matches.length,
      synced,
      refreshed,
      failures,
    },
    { status: 202 }
  );
}

/** Merged PR: record the merge on the matching request without changing status. */
async function handlePullRequest(
  payload: GitHubWebhookPayload
): Promise<NextResponse> {
  const pr = payload.pull_request;
  if (!pr || payload.action !== "closed" || pr.merged !== true) {
    return NextResponse.json(
      { ok: true, event: "pull_request", ignored: "not_merged" },
      { status: 202 }
    );
  }

  const url = pr.html_url ?? "";
  const number = typeof pr.number === "number" ? pr.number : null;
  const repoFullName =
    pr.base?.repo?.full_name ?? payload.repository?.full_name ?? "";

  let match: { id: string; requestId: string } | null = null;

  if (url) {
    match = await db.pullRequestRef.findFirst({
      where: { url },
      select: { id: true, requestId: true },
    });
  }

  // Fallback for older rows whose URL drifted: match the PR number against a
  // request whose company owns the repository.
  if (!match && number !== null && repoFullName) {
    const target = repoFullName.toLowerCase();
    const candidates = await db.pullRequestRef.findMany({
      where: { number },
      take: 50,
      select: {
        id: true,
        requestId: true,
        request: {
          select: {
            repoFullName: true,
            company: {
              select: {
                githubDefaultRepo: true,
                repos: { select: { fullName: true } },
              },
            },
          },
        },
      },
    });
    match =
      candidates.find((c) => {
        const requestRepo = c.request.repoFullName?.toLowerCase() ?? "";
        const defaultRepo =
          c.request.company.githubDefaultRepo?.toLowerCase() ?? "";
        return (
          requestRepo === target ||
          defaultRepo === target ||
          c.request.company.repos.some(
            (r) => r.fullName.toLowerCase() === target
          )
        );
      }) ?? null;
  }

  if (!match) {
    return NextResponse.json(
      { ok: true, event: "pull_request", matched: false },
      { status: 202 }
    );
  }

  const label = number !== null ? `#${number}` : "a pull request";
  await db.pipelineEvent.create({
    data: {
      requestId: match.requestId,
      stage: "github",
      level: "info",
      message: `Pull request ${label} merged${pr.title ? `: ${pr.title}` : ""}.`,
      data: JSON.stringify({
        event: "pull_request.merged",
        url,
        number,
        repo: repoFullName,
        mergedAt: pr.merged_at ?? null,
        mergeCommitSha: pr.merge_commit_sha ?? null,
      }),
    },
  });

  return NextResponse.json(
    { ok: true, event: "pull_request", matched: true, requestId: match.requestId },
    { status: 202 }
  );
}
