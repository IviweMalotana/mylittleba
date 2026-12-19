"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { isUnsafeHostname } from "@/lib/net/safe-url";
import { AGENT_ROLES, type AgentRole } from "@/lib/domain";
import {
  addCompanyRepo,
  normalizeRepoFullName,
  removeCompanyRepo,
  setCompanyDefaultRepo,
} from "@/lib/repos";
import { listUserRepos } from "@/lib/github";
import { enqueue } from "@/lib/queue";
import { startBaseline } from "@/lib/baseline/runner";
import {
  AI_PROVIDERS,
  isHttpUrl,
  isValidLoginPath,
  isValidPreviewTemplate,
  normalizeModelRoute,
} from "@/lib/company-config";
import {
  isValidMethodologySelection,
  normalizeMethodologySelection,
  resolveMethodology,
} from "@/lib/methodology/catalog";
import {
  isValidWritingStyle,
  parseWritingStyle,
  resolveWritingStyle,
} from "@/lib/writing-style";

/**
 * Company onboarding / runtime configuration.
 *
 * Everything here is company-scoped and guarded by `can.manageCompany`; the
 * pages also hide the controls for other roles, so a stray POST is the only
 * way to reach them and it is refused.
 */

export type CompanyFormState =
  | { ok?: string; error?: string; warning?: string }
  | undefined;

export interface RepoSuggestions {
  repos: string[];
  error?: string;
}

const runtimeSchema = z
  .object({
    appBaseUrl: z.string().trim().max(500, "Keep the app URL under 500 characters."),
    previewUrlTemplate: z
      .string()
      .trim()
      .max(500, "Keep the preview template under 500 characters."),
    appLoginPath: z.string().trim().max(200, "Keep the login path under 200 characters."),
    appTestEmail: z.string().trim().max(320, "Keep the test email under 320 characters."),
    appTestPassword: z.string().max(500, "Keep the test password under 500 characters."),
    requireBrowserVerification: z.boolean(),
    clearAppTestPassword: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (value.appBaseUrl && !isHttpUrl(value.appBaseUrl)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["appBaseUrl"],
        message: "App base URL must be a full http(s) URL, e.g. https://app.acme.com.",
      });
    }
    if (value.appBaseUrl) {
      try {
        const url = new URL(value.appBaseUrl);
        if (url.username || url.password || isUnsafeHostname(url.hostname)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["appBaseUrl"],
            message: "App base URL must be a public host, not a private or local address.",
          });
        }
      } catch {
        // Reported by the isHttpUrl check above.
      }
    }
    if (value.previewUrlTemplate) {
      try {
        const probe = value.previewUrlTemplate
          .replace(/\{branch\}/g, "branch")
          .replace(/\{repoName\}/g, "repo")
          .replace(/\{repo\}/g, "owner/repo");
        const url = new URL(probe);
        if (url.username || url.password || isUnsafeHostname(url.hostname)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["previewUrlTemplate"],
            message: "Preview template must point at a public host.",
          });
        }
      } catch {
        // Reported by the isValidPreviewTemplate check above.
      }
    }
    if (value.previewUrlTemplate && !isValidPreviewTemplate(value.previewUrlTemplate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["previewUrlTemplate"],
        message:
          "Preview template must be a full URL using {branch}, {repo} or {repoName}, " +
          "e.g. https://app-{branch}.up.railway.app.",
      });
    }
    if (value.appLoginPath && !isValidLoginPath(value.appLoginPath)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["appLoginPath"],
        message: "Login path must start with / (e.g. /login) or be a full http(s) URL.",
      });
    }
    if (value.appTestEmail && !z.string().email().safeParse(value.appTestEmail).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["appTestEmail"],
        message: "Test email doesn't look like an email address.",
      });
    }
  });

/**
 * Save the app/browser/QA runtime settings and the per-agent model routing.
 *
 * The test password is write-only: a blank field keeps whatever cipher is
 * already stored; the plaintext is encrypted with AUTH_SECRET and never read
 * back into the UI.
 */
export async function saveCompanyRuntimeSettings(
  _prev: CompanyFormState,
  formData: FormData
): Promise<CompanyFormState> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) {
    return { error: "Only owners and admins can change company settings." };
  }

  const parsed = runtimeSchema.safeParse({
    appBaseUrl: String(formData.get("appBaseUrl") ?? ""),
    previewUrlTemplate: String(formData.get("previewUrlTemplate") ?? ""),
    appLoginPath: String(formData.get("appLoginPath") ?? ""),
    appTestEmail: String(formData.get("appTestEmail") ?? ""),
    appTestPassword: String(formData.get("appTestPassword") ?? ""),
    requireBrowserVerification: formData.get("requireBrowserVerification") === "on",
    clearAppTestPassword: formData.get("clearAppTestPassword") === "on",
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check the values and try again." };
  }
  const values = parsed.data;

  // Keep only valid provider:model entries; report the rest instead of failing
  // the whole save (a blank field means "use the deployment default").
  const routing: Partial<Record<AgentRole, string>> = {};
  const invalid: string[] = [];
  for (const role of AGENT_ROLES) {
    const raw = String(formData.get(`routing_${role}`) ?? "").trim();
    if (!raw) continue;
    const route = normalizeModelRoute(raw);
    if (route) routing[role] = route;
    else invalid.push(role);
  }

  const passwordUpdate =
    values.appTestPassword.trim().length > 0
      ? encryptSecret(values.appTestPassword)
      : values.clearAppTestPassword
        ? null
        : undefined;

  await db.company.update({
    where: { id: user.companyId },
    data: {
      appBaseUrl: values.appBaseUrl || null,
      previewUrlTemplate: values.previewUrlTemplate || null,
      appLoginPath: values.appLoginPath || null,
      appTestEmail: values.appTestEmail || null,
      requireBrowserVerification: values.requireBrowserVerification,
      modelRouting: JSON.stringify(routing),
      ...(passwordUpdate !== undefined
        ? { appTestPasswordCipher: passwordUpdate }
        : {}),
    },
  });

  revalidatePath("/settings");
  revalidatePath("/integrations");
  revalidatePath("/requests/new");

  if (invalid.length > 0) {
    return {
      ok: "Settings saved.",
      warning:
        `Ignored routing for ${invalid.join(", ")} — use deepseek:model with provider ` +
        `${AI_PROVIDERS.join(", ")}.`,
    };
  }
  return { ok: "Settings saved." };
}

/**
 * Persist the company's methodology stack. The resolved blueprint is applied to
 * new agent runs; existing requests keep their stored snapshot.
 */
export async function saveMethodologySettings(
  _prev: CompanyFormState,
  formData: FormData
): Promise<CompanyFormState> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) {
    return { error: "Only owners and admins can change the methodology." };
  }

  const raw = {
    analysis: String(formData.get("analysis") ?? ""),
    delivery: String(formData.get("delivery") ?? ""),
    product: String(formData.get("product") ?? ""),
    quality: String(formData.get("quality") ?? ""),
    governance: String(formData.get("governance") ?? ""),
  };
  if (!isValidMethodologySelection(raw)) {
    return { error: "Choose one valid framework in each category." };
  }

  const selection = normalizeMethodologySelection(raw);
  const resolved = resolveMethodology(selection);

  await db.company.update({
    where: { id: user.companyId },
    data: { methodologyConfig: JSON.stringify(selection) },
  });

  revalidatePath("/settings");
  revalidatePath("/integrations");
  revalidatePath("/requests");
  revalidatePath("/requests/new");

  const premiumPacks = resolved.profiles.filter(
    (profile) => profile.tier === "premium"
  ).length;
  const warning =
    premiumPacks > 0
      ? `${premiumPacks} premium pack${premiumPacks === 1 ? "" : "s"} enabled.`
      : undefined;

  return {
    ok: `Methodology saved: ${resolved.label}.`,
    warning,
  };
}

/**
 * Persist the company's structured writing style. This is separate from the
 * free-text company "voice" because it must be reliably applied by every agent.
 */
export async function saveWritingStyleSettings(
  _prev: CompanyFormState,
  formData: FormData
): Promise<CompanyFormState> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) {
    return { error: "Only owners and admins can change the writing style." };
  }

  const bannedRaw = String(formData.get("bannedPhrases") ?? "");
  const termsRaw = String(formData.get("preferredTerms") ?? "");
  const raw = {
    tone: String(formData.get("tone") ?? ""),
    person: String(formData.get("person") ?? ""),
    length: String(formData.get("length") ?? ""),
    readingLevel: String(formData.get("readingLevel") ?? ""),
    bannedPhrases: bannedRaw
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 40),
    preferredTerms: termsRaw
      .split(/\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 40),
    sample: String(formData.get("sample") ?? "").trim().slice(0, 2000),
  };

  if (!isValidWritingStyle(raw)) {
    return { error: "Choose a valid tone, person, length and reading level." };
  }

  const style = parseWritingStyle(raw);
  await db.company.update({
    where: { id: user.companyId },
    data: { writingStyleConfig: JSON.stringify(style) },
  });

  revalidatePath("/settings");
  revalidatePath("/requests");
  revalidatePath("/requests/new");

  return { ok: `Writing style saved: ${resolveWritingStyle(style).label}.` };
}

/**
 * Unsync wipes every repository/design-derived snapshot for this workspace:
 * current Sync outputs, output history versions, per-request feature change
 * bundles and demos, queued sync jobs, live preview config and saved repo
 * previews. User-authored requests and stories remain.
 */
export async function unsyncGithubWorkspace(): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) return;
  const { unsyncWorkspace } = await import("@/lib/sync");
  await unsyncWorkspace(user.companyId);
  revalidatePath("/settings");
  revalidatePath("/dashboard");
  revalidatePath("/requests");
  redirect("/settings?code=unsynced");
}

/**
 * Unlink GitHub. Requires the workspace to be unsynced first so no stale
 * snapshot, feature demo or preview config from the old repo remains. Clears
 * the OAuth identity and token plus the default-repo mirror; repo rows are
 * kept but lose their default flag.
 */
export async function disconnectGithub(): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) return;

  const { isWorkspaceSynced, resetWorkspaceOutputs } = await import("@/lib/sync");
  if (await isWorkspaceSynced(user.companyId)) {
    redirect("/settings?code=unsync-first");
  }

  await db.company.update({
    where: { id: user.companyId },
    data: {
      githubConnected: false,
      githubLogin: null,
      githubAvatarUrl: null,
      githubAccessToken: null,
      githubRefreshToken: null,
      githubTokenExpiresAt: null,
      githubDefaultRepo: null,
    },
  });
  await db.repo.updateMany({
    where: { companyId: user.companyId },
    data: { isDefault: false },
  });
  await db.repoPreview.deleteMany({ where: { companyId: user.companyId } }).catch(() => null);
  await resetWorkspaceOutputs(user.companyId);

  revalidatePath("/settings");
  revalidatePath("/dashboard");
  revalidatePath("/integrations");
  revalidatePath("/requests");
  redirect("/settings?code=disconnected");
}

/** Attach an `owner/name` repository; the first one becomes the default. */
export async function addRepo(
  _prev: CompanyFormState,
  formData: FormData
): Promise<CompanyFormState> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) {
    return { error: "Only owners and admins can manage repositories." };
  }

  const raw = String(formData.get("repoFullName") ?? "");
  const fullName = normalizeRepoFullName(raw);
  if (!fullName) {
    return { error: "Enter a repository as owner/name, e.g. acme/webapp." };
  }

  const existing = await db.repo.findUnique({
    where: { companyId_fullName: { companyId: user.companyId, fullName } },
  });
  if (!existing) await addCompanyRepo(user.companyId, fullName);

  // addCompanyRepo only promotes the very first repo. After a disconnect (or
  // when repos outlive a cleared default) there may be rows but no default, so
  // promote the repo the user just added.
  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: { githubDefaultRepo: true },
  });
  if (!company?.githubDefaultRepo) {
    const repo =
      existing ??
      (await db.repo.findUnique({
        where: { companyId_fullName: { companyId: user.companyId, fullName } },
      }));
    if (repo) await setCompanyDefaultRepo(user.companyId, repo.id);
  }

  revalidatePath("/settings");
  revalidatePath("/integrations");
  revalidatePath("/requests");
  revalidatePath("/requests/new");
  return {
    ok: existing
      ? `${fullName} is already connected.`
      : `Added ${fullName}.`,
  };
}

export async function setDefaultRepo(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) return;

  const repoId = String(formData.get("repoId") ?? "");
  if (!repoId) return;

  await setCompanyDefaultRepo(user.companyId, repoId);
  revalidatePath("/settings");
  revalidatePath("/integrations");
  revalidatePath("/requests");
  revalidatePath("/requests/new");
}

/** Remove a repo; the UI confirms first, then calls this with the repo id. */
/** One-click add from the GitHub repository list. */
export async function addRepoQuick(formData: FormData): Promise<void> {
  const fullName = String(formData.get("repoFullName") ?? "");
  const forwarded = new FormData();
  forwarded.set("repoFullName", fullName);
  await addRepo(undefined, forwarded);
}

export async function removeRepo(repoId: string): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) return;
  if (!repoId) return;

  await removeCompanyRepo(user.companyId, repoId);
  revalidatePath("/settings");
  revalidatePath("/integrations");
  revalidatePath("/requests");
  revalidatePath("/requests/new");
}

/**
 * Fetch the connected account's repos for the add-repo datalist. The OAuth
 * token is decrypted server-side only; the browser receives names, never the
 * token. Called on demand so a slow/unavailable GitHub can't stall the
 * settings page render.
 */
export async function loadGithubRepoSuggestions(): Promise<RepoSuggestions> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) {
    return { repos: [], error: "Only owners and admins can browse repositories." };
  }

  const { getCompanyGithubToken } = await import("@/lib/github-token");
  const token = await getCompanyGithubToken(user.companyId);
  if (!token) {
    return { repos: [], error: "Connect GitHub first to load your repositories." };
  }

  try {
    const repos = await listUserRepos(token);
    return {
      repos: repos.map((repo) => repo.fullName).sort((a, b) => a.localeCompare(b)),
    };
  } catch (err) {
    return {
      repos: [],
      error: `GitHub didn't return repositories: ${(err as Error).message}`,
    };
  }
}

/** Index the connected repository so agents can work from the real codebase. */
export async function scanCodebase(): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) return;

  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: { githubConnected: true, githubDefaultRepo: true },
  });
  if (!company?.githubConnected || !company.githubDefaultRepo) {
    redirect("/connections?scan=not-connected");
  }

  const project = await db.project.findFirst({
    where: { companyId: user.companyId, repoFullName: company.githubDefaultRepo },
    select: { jiraProjectKey: true },
  });
  await startBaseline(user.companyId, {
    repo: company.githubDefaultRepo,
    jiraProjectKey: project?.jiraProjectKey ?? null,
  });
  revalidatePath("/connections");
  redirect("/connections?scan=started");
}