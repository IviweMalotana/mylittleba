import { db } from "./db";
import { decryptSecret, encryptSecret } from "./crypto";
import { env } from "./env";

const RAILWAY_API = "https://backboard.railway.com/graphql/v2";
const GITHUB_API = "https://api.github.com";

async function railwayGraphql<T = Record<string, unknown>>(
  token: string,
  query: string,
  variables?: Record<string, unknown>
): Promise<T> {
  const res = await fetch(RAILWAY_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "MyLittleBA",
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = (await res.json()) as { data?: T; errors?: Array<{ message?: string }> };
  if (!res.ok || json.errors?.length) {
    throw new Error(
      `Railway API failed: ${json.errors?.map((e) => e.message).filter(Boolean).join("; ") || `HTTP ${res.status}`}`
    );
  }
  return (json.data ?? {}) as T;
}

function companyRailwayToken(value: string | null | undefined): string | null {
  const stored = decryptSecret(value);
  if (stored) return stored;
  return (
    process.env.RAILWAY_PREVIEW_TOKEN ||
    process.env.RAILWAY_API_TOKEN ||
    process.env.RAILWAY_TOKEN ||
    null
  );
}

/**
 * Called during workspace Sync. If Railway is configured (per company or via
 * environment variables for the demo workspace), validate and persist the
 * project/service/production-environment IDs so branch previews can be created
 * later without repeating discovery.
 */
export async function ensureRailwayPreviewConfig(
  companyId: string
): Promise<{ configured: boolean; reason?: string }> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: {
      railwayTokenCipher: true,
      railwayProjectId: true,
      railwayServiceId: true,
      railwayProductionEnvironmentId: true,
    },
  });
  if (!company) return { configured: false, reason: "company not found" };
  const token = companyRailwayToken(company.railwayTokenCipher);
  const projectId = company.railwayProjectId || process.env.RAILWAY_PROJECT_ID || "";
  const serviceId = company.railwayServiceId || process.env.RAILWAY_SERVICE_ID || "";
  if (!token || !projectId || !serviceId) {
    return { configured: false, reason: "Railway preview config not set for this company" };
  }
  try {
    const data = await railwayGraphql<{
      project?: {
        environments?: { edges?: Array<{ node?: { id?: string; name?: string } }> };
        services?: { edges?: Array<{ node?: { id?: string; name?: string } }> };
      };
    }>(
      token,
      `query($id:String!){ project(id:$id){ environments{edges{node{id name}}} services{edges{node{id name}}} } }`,
      { id: projectId }
    );
    const envs = data.project?.environments?.edges?.map((e) => e.node).filter(Boolean) ?? [];
    const services = data.project?.services?.edges?.map((e) => e.node).filter(Boolean) ?? [];
    if (!services.some((s) => s?.id === serviceId)) {
      return { configured: false, reason: "Railway service not found in project" };
    }
    const prod = envs.find((e) => e?.name === "production") ?? envs[0];
    if (!prod?.id) return { configured: false, reason: "Railway production environment not found" };
    await db.company.update({
      where: { id: companyId },
      data: {
        railwayTokenCipher: company.railwayTokenCipher || encryptSecret(token),
        railwayProjectId: projectId,
        railwayServiceId: serviceId,
        railwayProductionEnvironmentId: prod.id,
      },
    });
    return { configured: true };
  } catch (error) {
    return { configured: false, reason: (error as Error).message };
  }
}

export interface PreviewFile {
  path: string;
  contents: string;
}

async function githubJson<T>(
  token: string,
  url: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "MyLittleBA",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GitHub API ${res.status}: ${body.slice(0, 240)}`);
  }
  return (await res.json()) as T;
}

/** Commit proposed file contents onto a temporary branch off the baseline commit. */
export async function pushTemporaryPreviewBranch(args: {
  token: string;
  repo: string;
  baseSha: string;
  branch: string;
  files: PreviewFile[];
  message: string;
}): Promise<{ branch: string; commitSha: string }> {
  const { token, repo, baseSha, branch, files, message } = args;
  const encoder = new TextEncoder();
  const base64 = (value: string) => {
    const bytes = encoder.encode(value);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  };
  const blobs = [];
  for (const file of files) {
    const blob = await githubJson<{ sha: string }>(token, `${GITHUB_API}/repos/${repo}/git/blobs`, {
      method: "POST",
      body: JSON.stringify({ content: base64(file.contents), encoding: "base64" }),
    });
    blobs.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const baseCommit = await githubJson<{ tree: { sha: string } }>(
    token,
    `${GITHUB_API}/repos/${repo}/git/commits/${baseSha}`
  );
  const tree = await githubJson<{ sha: string }>(token, `${GITHUB_API}/repos/${repo}/git/trees`, {
    method: "POST",
    body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree: blobs }),
  });
  const commit = await githubJson<{ sha: string }>(
    token,
    `${GITHUB_API}/repos/${repo}/git/commits`,
    {
      method: "POST",
      body: JSON.stringify({ message, tree: tree.sha, parents: [baseSha] }),
    }
  );
  await githubJson(token, `${GITHUB_API}/repos/${repo}/git/refs`, {
    method: "POST",
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }),
  });
  return { branch, commitSha: commit.sha };
}

export async function deleteTemporaryBranch(token: string, repo: string, branch: string): Promise<void> {
  try {
    await fetch(
      `${GITHUB_API}/repos/${repo}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "MyLittleBA",
        },
      }
    );
  } catch {
    /* best effort cleanup */
  }
}

async function getPreviewDeployment(
  token: string,
  environmentId: string,
  serviceId: string
): Promise<{ status?: string; url?: string; domain?: string }> {
  const data = await railwayGraphql<{
    environment?: {
      serviceInstances?: {
        edges?: Array<{
          node?: {
            serviceId?: string;
            latestDeployment?: { id?: string; status?: string; url?: string; staticUrl?: string };
            domains?: { serviceDomains?: Array<{ domain?: string }> };
          };
        }>;
      };
    };
  }>(
    token,
    `query($e:String!){ environment(id:$e){ serviceInstances{ edges{ node{ serviceId domains{ serviceDomains { domain } } latestDeployment { id status url staticUrl } } } } } }`,
    { e: environmentId }
  );
  const node =
    data.environment?.serviceInstances?.edges
      ?.map((edge) => edge.node)
      .find((item) => item?.serviceId === serviceId) ??
    data.environment?.serviceInstances?.edges?.[0]?.node;
  return {
    status: node?.latestDeployment?.status,
    url: node?.latestDeployment?.url || node?.latestDeployment?.staticUrl || "",
    domain: node?.domains?.serviceDomains?.[0]?.domain || "",
  };
}

/**
 * Create an ephemeral Railway environment cloned from production, deploy a
 * specific commit, wait for its public URL, and return a cleanup callback.
 */
export async function createRailwayBranchPreview(args: {
  companyId: string;
  repo: string;
  branch: string;
  commitSha: string;
  environmentName?: string;
}): Promise<{
  url: string;
  environmentId: string;
  branch: string;
  commitSha: string;
  cleanup: () => Promise<void>;
}> {
  const company = await db.company.findUnique({
    where: { id: args.companyId },
    select: {
      railwayTokenCipher: true,
      railwayProjectId: true,
      railwayServiceId: true,
      railwayProductionEnvironmentId: true,
    },
  });
  if (!company) throw new Error("Company not found.");
  const token = companyRailwayToken(company.railwayTokenCipher);
  if (!token) throw new Error("Railway preview token is not configured.");
  let projectId = company.railwayProjectId || "";
  let serviceId = company.railwayServiceId || "";
  let prodEnvId = company.railwayProductionEnvironmentId || "";
  if (!projectId || !serviceId || !prodEnvId) {
    const ensured = await ensureRailwayPreviewConfig(args.companyId);
    if (!ensured.configured) throw new Error(ensured.reason || "Railway preview config invalid.");
    const refreshed = await db.company.findUniqueOrThrow({
      where: { id: args.companyId },
      select: {
        railwayProjectId: true,
        railwayServiceId: true,
        railwayProductionEnvironmentId: true,
      },
    });
    projectId = refreshed.railwayProjectId || "";
    serviceId = refreshed.railwayServiceId || "";
    prodEnvId = refreshed.railwayProductionEnvironmentId || "";
  }
  const safeSlug = args.branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(-16)
    .replace(/-+$/g, "");
  const envName =
    args.environmentName ||
    `preview-${safeSlug || Date.now().toString(36).slice(-6)}`.slice(0, 32);
  const created = await railwayGraphql<{ environmentCreate?: { id?: string } }>(
    token,
    `mutation($input:EnvironmentCreateInput!){ environmentCreate(input:$input){ id name } }`,
    {
      input: {
        projectId,
        name: envName,
        sourceEnvironmentId: prodEnvId,
        skipInitialDeploys: true,
      },
    }
  );
  const environmentId = created.environmentCreate?.id;
  if (!environmentId) throw new Error("Railway did not return a preview environment ID.");
  const cleanup = async () => {
    await railwayGraphql(token, `mutation($id:String!){ environmentDelete(id:$id) }`, {
      id: environmentId,
    }).catch(() => null);
  };
  try {
    let createdDomainUrl = "";
    try {
      const domainRes = await railwayGraphql<{
        serviceDomainCreate?: { id?: string; domain?: string };
      }>(
        token,
        `mutation($input:ServiceDomainCreateInput!){ serviceDomainCreate(input:$input){ id domain } }`,
        { input: { environmentId, serviceId } }
      );
      if (domainRes.serviceDomainCreate?.domain) {
        createdDomainUrl = `https://${domainRes.serviceDomainCreate.domain}`;
      }
    } catch {
      /* domain may already exist */
    }
    const deploy = await railwayGraphql<{ serviceInstanceDeployV2?: string }>(
      token,
      `mutation($commitSha:String!,$environmentId:String!,$serviceId:String!){ serviceInstanceDeployV2(commitSha:$commitSha, environmentId:$environmentId, serviceId:$serviceId) }`,
      { commitSha: args.commitSha, environmentId, serviceId }
    );
    const deploymentId = deploy.serviceInstanceDeployV2;
    const started = Date.now();
    let url = "";
    let lastStatus = "QUEUED";
    while (Date.now() - started < 210000) {
      if (deploymentId) {
        try {
          const dep = await railwayGraphql<{
            deployment?: { status?: string; url?: string; staticUrl?: string };
          }>(
            token,
            `query($id:String!){ deployment(id:$id){ status url staticUrl } }`,
            { id: deploymentId }
          );
          lastStatus = dep.deployment?.status || lastStatus;
          const rawUrl = dep.deployment?.url || dep.deployment?.staticUrl || "";
          url = rawUrl ? (/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`) : "";
          if (lastStatus === "FAILED" || lastStatus === "CRASHED") {
            throw new Error(`Railway preview deployment ${lastStatus.toLowerCase()}.`);
          }
        } catch (error) {
          if (/preview deployment/i.test((error as Error).message)) throw error;
        }
      }
      if (!url) {
        const info = await getPreviewDeployment(token, environmentId, serviceId).catch(() => null);
        if (info?.status) lastStatus = info.status;
        url = info?.url || (info?.domain ? `https://${info.domain}` : "");
        if (lastStatus === "FAILED" || lastStatus === "CRASHED") {
          throw new Error(`Railway preview deployment ${lastStatus.toLowerCase()}.`);
        }
      }
      if (!url) url = createdDomainUrl;
      if (url) {
        try {
          const res = await fetch(url, { redirect: "manual" });
          if (res.status < 500) break;
        } catch {
          /* wait for health */
        }
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    if (!url || Date.now() - started >= 210000) {
      throw new Error(`Railway preview did not become healthy (last status: ${lastStatus}).`);
    }
    return {
      url: url.replace(/\/$/, ""),
      environmentId,
      branch: args.branch,
      commitSha: args.commitSha,
      cleanup,
    };
  } catch (error) {
    await cleanup().catch(() => null);
    throw error;
  }
}

/** Convenience helper: push the proposed files to a temp branch and create its Railway preview. */
export async function deployBranchPreviewFromFiles(args: {
  companyId: string;
  requestId: string;
  repo: string;
  baseSha: string;
  githubToken: string;
  files: PreviewFile[];
  message: string;
}): Promise<{
  url: string;
  branch: string;
  commitSha: string;
  environmentId: string;
  cleanup: () => Promise<void>;
}> {
  const branch = `mylittleba/preview-${args.requestId.slice(-8)}-${Date.now().toString(36).slice(-4)}`;
  const pushed = await pushTemporaryPreviewBranch({
    token: args.githubToken,
    repo: args.repo,
    baseSha: args.baseSha,
    branch,
    files: args.files,
    message: args.message,
  });
  try {
    const preview = await createRailwayBranchPreview({
      companyId: args.companyId,
      repo: args.repo,
      branch: pushed.branch,
      commitSha: pushed.commitSha,
    });
    return {
      ...preview,
      cleanup: async () => {
        await preview.cleanup().catch(() => null);
        await deleteTemporaryBranch(args.githubToken, args.repo, pushed.branch);
      },
    };
  } catch (error) {
    await deleteTemporaryBranch(args.githubToken, args.repo, pushed.branch);
    throw error;
  }
}
