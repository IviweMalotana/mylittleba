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

function companyRailwayToken(
  value: string | null | undefined,
  companyProjectId?: string | null
): string | null {
  const stored = decryptSecret(value);
  const envToken = process.env.MYLITTLEBA_RAILWAY_TOKEN || "";
  const envProject = process.env.MYLITTLEBA_RAILWAY_PROJECT_ID || "";
  // When the deployment-level Railway config targets the same project, the
  // environment token is the freshest one (CLI login tokens rotate). Prefer it
  // over an older encrypted copy saved during a previous Sync.
  if (envToken && envProject && companyProjectId === envProject) return envToken;
  return stored || envToken || null;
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
      githubDefaultRepo: true,
      railwayTokenCipher: true,
      railwayProjectId: true,
      railwayServiceId: true,
      railwayProductionEnvironmentId: true,
    },
  });
  if (!company) return { configured: false, reason: "company not found" };
  const storedToken = decryptSecret(company.railwayTokenCipher);
  const envRepo = process.env.MYLITTLEBA_RAILWAY_REPO || "";
  if (!storedToken && envRepo && company.githubDefaultRepo !== envRepo) {
    return { configured: false, reason: "Railway preview env config is for a different repository" };
  }
  const projectId = company.railwayProjectId || process.env.MYLITTLEBA_RAILWAY_PROJECT_ID || "";
  const token = companyRailwayToken(company.railwayTokenCipher, projectId);
  const serviceId = company.railwayServiceId || process.env.MYLITTLEBA_RAILWAY_SERVICE_ID || "";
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

/**
 * Create fresh empty volumes for volume-backed dependency services cloned from
 * production (e.g. Postgres) and start those services in the preview env.
 * No production data is copied.
 */
async function provisionClonedDependencies(
  token: string,
  projectId: string,
  productionEnvironmentId: string,
  previewEnvironmentId: string,
  appServiceId: string
): Promise<void> {
  if (!productionEnvironmentId) return;
  const data = await railwayGraphql<{
    project?: {
      volumes?: {
        edges?: Array<{
          node?: {
            volumeInstances?: {
              edges?: Array<{
                node?: {
                  mountPath?: string;
                  serviceId?: string;
                  environmentId?: string;
                  region?: string;
                };
              }>;
            };
          };
        }>;
      };
    };
  }>(
    token,
    `query($id:String!){ project(id:$id){ volumes{edges{node{volumeInstances{edges{node{mountPath serviceId environmentId region}}}}}} } }`,
    { id: projectId }
  );
  type VolumeNode = {
    mountPath?: string;
    serviceId?: string;
    environmentId?: string;
    region?: string;
  };
  const instances = (data.project?.volumes?.edges ?? [])
    .flatMap((edge) => edge.node?.volumeInstances?.edges ?? [])
    .map((edge) => edge.node)
    .filter(
      (node): node is VolumeNode & { mountPath: string; serviceId: string; environmentId: string } =>
        node != null &&
        node.environmentId === productionEnvironmentId &&
        Boolean(node.serviceId) &&
        node.serviceId !== appServiceId &&
        Boolean(node.mountPath)
    );
  if (instances.length === 0) return;

  const deployedServices = new Set<string>();
  for (const instance of instances) {
    try {
      await railwayGraphql(
        token,
        `mutation($input:VolumeCreateInput!){ volumeCreate(input:$input){ id } }`,
        {
          input: {
            projectId,
            environmentId: previewEnvironmentId,
            serviceId: instance.serviceId,
            mountPath: instance.mountPath,
            ...(instance.region ? { region: instance.region } : {}),
          },
        }
      );
      if (instance.serviceId && !deployedServices.has(instance.serviceId)) {
        deployedServices.add(instance.serviceId);
        await railwayGraphql(
          token,
          `mutation($e:String!,$s:String!){ serviceInstanceDeploy(environmentId:$e, serviceId:$s) }`,
          { e: previewEnvironmentId, s: instance.serviceId }
        );
      }
    } catch (error) {
      throw new Error(
        `Could not provision preview database service: ${(error as Error).message}`
      );
    }
  }

  // Wait for dependency services (databases) to become healthy before the app
  // starts its migration/seed boot step.
  for (const dependencyServiceId of deployedServices) {
    let status = "";
    for (let attempt = 0; attempt < 2 && status !== "SUCCESS"; attempt++) {
      if (attempt > 0) {
        // A freshly created volume occasionally fails its first boot; retry once.
        await railwayGraphql(
          token,
          `mutation($e:String!,$s:String!){ serviceInstanceDeploy(environmentId:$e, serviceId:$s) }`,
          { e: previewEnvironmentId, s: dependencyServiceId }
        ).catch(() => null);
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
      const started = Date.now();
      status = "";
      while (Date.now() - started < 120_000) {
        const info = await getPreviewDeployment(
          token,
          previewEnvironmentId,
          dependencyServiceId
        ).catch(() => null);
        status = info?.status || status;
        if (status === "SUCCESS") break;
        if (status === "FAILED" || status === "CRASHED") break;
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      if (status === "FAILED" || status === "CRASHED") {
        if (attempt === 0) continue;
        throw new Error(`Preview dependency service ${status.toLowerCase()}.`);
      }
    }
    if (status !== "SUCCESS") {
      throw new Error(
        `Preview dependency service did not become healthy (last status: ${status || "unknown"}).`
      );
    }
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
  const token = companyRailwayToken(
    company.railwayTokenCipher,
    company.railwayProjectId || process.env.MYLITTLEBA_RAILWAY_PROJECT_ID
  );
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
  let lastDeploymentId = "";
  try {
    // Preview environments boot with a fresh database. Enable demo seeding in
    // the cloned app so preview accounts exist for role-based design capture
    // (apps that do not read DEMO_MODE simply ignore it).
    await railwayGraphql(
      token,
      `mutation($input:VariableUpsertInput!){ variableUpsert(input:$input) }`,
      {
        input: {
          projectId,
          environmentId,
          serviceId,
          name: "DEMO_MODE",
          value: "1",
          skipDeploys: true,
        },
      }
    ).catch(() => null);
    // Railway clones environment variables and service definitions but not the
    // production data volumes. Provision fresh, empty volumes for supporting
    // services (for example Postgres) and start them before the app boots. The
    // app's own start/migration/seed commands then create schema + demo data in
    // this disposable preview database — production data is never copied.
    await provisionClonedDependencies(token, projectId, prodEnvId, environmentId, serviceId);
    const createdDomainUrl = "";
    const deploy = await railwayGraphql<{ serviceInstanceDeployV2?: string }>(
      token,
      `mutation($commitSha:String!,$environmentId:String!,$serviceId:String!){ serviceInstanceDeployV2(commitSha:$commitSha, environmentId:$environmentId, serviceId:$serviceId) }`,
      { commitSha: args.commitSha, environmentId, serviceId }
    );
    const deploymentId = deploy.serviceInstanceDeployV2;
    if (deploymentId) lastDeploymentId = deploymentId;
    const started = Date.now();
    let url = "";
    let lastStatus = "QUEUED";
    while (Date.now() - started < 360000) {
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
          if (lastStatus === "SUCCESS" && res.status >= 200 && res.status < 400) break;
        } catch {
          /* wait for health */
        }
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
    if (!url || Date.now() - started >= 360000) {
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
    let detail = (error as Error).message || "Railway preview failed.";
    if (lastDeploymentId) {
      // Give the platform a moment to flush final build/type errors.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const collected: string[] = [];
      for (const [label, field] of [
        ["Deployment logs", "deploymentLogs"],
        ["Build logs", "buildLogs"],
      ] as const) {
        try {
          const logs = await railwayGraphql<{
            deploymentLogs?: Array<{ message?: string; severity?: string }>;
            buildLogs?: Array<{ message?: string; severity?: string }>;
          }>(
            token,
            `query($id:String!){ ${field}(deploymentId:$id, limit:300){ message severity } }`,
            { id: lastDeploymentId }
          );
          const entries = (field === "buildLogs" ? logs.buildLogs : logs.deploymentLogs) ?? [];
          const lines = entries
            .map((entry) => `${entry.severity === "error" ? "ERROR: " : ""}${(entry.message ?? "").trim()}`)
            .filter((line) => line.length > 0)
            .slice(-70);
          if (lines.length > 0) collected.push(`${label} (tail):\n${lines.join("\n")}`);
        } catch (logError) {
          collected.push(`${label} unavailable: ${(logError as Error).message}`);
        }
      }
      if (collected.length > 0) detail += `\n\n${collected.join("\n\n")}`;
    }
    await cleanup().catch(() => null);
    const capped =
      detail.length > 11000 ? `${detail.slice(0, 300)}\n...\n${detail.slice(-10600)}` : detail;
    throw new Error(capped);
  }
}

/** Delete a persisted Railway preview environment by its Railway environment id. */
export async function deleteRailwayPreviewEnvironment(
  companyId: string,
  environmentId: string
): Promise<void> {
  if (!environmentId) return;
  try {
    const company = await db.company.findUnique({
      where: { id: companyId },
      select: { railwayTokenCipher: true, railwayProjectId: true },
    });
    const projectId = company?.railwayProjectId || process.env.MYLITTLEBA_RAILWAY_PROJECT_ID || "";
    const token = companyRailwayToken(company?.railwayTokenCipher, projectId);
    if (!token) return;
    // Deleting an environment leaves its cloned Postgres volume behind; Railway
    // caps projects at 10 volumes, so remove volumes attached to this preview
    // environment explicitly (before and after the environment itself is gone,
    // because Railway may keep the volume attached until the environment delete
    // finishes).
    const purgeVolumes = async (): Promise<number> => {
      if (!projectId) return 0;
      let remaining = 0;
      try {
        const volumes = await railwayGraphql<{
          project?: {
            volumes?: {
              edges?: Array<{
                node?: {
                  id?: string;
                  volumeInstances?: { edges?: Array<{ node?: { environmentId?: string } }> };
                };
              }>;
            };
          };
        }>(
          token,
          `query($id:String!){ project(id:$id){ volumes{edges{node{id volumeInstances{edges{node{environmentId}}}}}} } }`,
          { id: projectId }
        );
        for (const edge of volumes.project?.volumes?.edges ?? []) {
          const vol = edge.node;
          if (!vol?.id) continue;
          const attached = (vol.volumeInstances?.edges ?? []).some(
            (item) => item.node?.environmentId === environmentId
          );
          if (!attached) continue;
          remaining++;
          await railwayGraphql(token, `mutation($id:String!){ volumeDelete(volumeId:$id) }`, {
            id: vol.id,
          }).catch(() => null);
        }
      } catch {
        /* volume cleanup is best effort */
      }
      return remaining;
    };
    await purgeVolumes();
    await railwayGraphql(token, `mutation($id:String!){ environmentDelete(id:$id) }`, {
      id: environmentId,
    }).catch(() => null);
    for (let attempt = 0; attempt < 3; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      const remaining = await purgeVolumes();
      if (remaining === 0) break;
    }
  } catch {
    /* best effort cleanup */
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
  environmentName?: string;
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
      environmentName: args.environmentName,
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
