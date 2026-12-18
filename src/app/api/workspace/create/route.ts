import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { setActiveWorkspace } from "@/lib/auth";
import { enqueueCompanyJob } from "@/lib/queue";

export const dynamic = "force-dynamic";

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42) || "workspace"
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);

  const form = await req.formData();
  const name = String(form.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) {
    return NextResponse.redirect(new URL("/dashboard", env.APP_URL), 303);
  }
  const repoInput = String(form.get("repoFullName") ?? "").trim();
  const copyGithub = form.get("copyGithub") === "1";
  const copyJira = form.get("copyJira") === "1";
  const copyPreview = form.get("copyPreview") === "1";

  const [current, currentJira] = await Promise.all([
    db.company.findUnique({ where: { id: user.companyId } }),
    db.jiraConnection.findUnique({ where: { companyId: user.companyId } }),
  ]);

  const repo =
    repoInput ||
    (copyGithub ? current?.githubDefaultRepo ?? "" : "") ||
    current?.githubDefaultRepo ||
    "";
  const repoPreview =
    repo && copyPreview
      ? await db.repoPreview
          .findUnique({
            where: {
              companyId_repoFullName: { companyId: user.companyId, repoFullName: repo },
            },
          })
          .catch(() => null)
      : null;
  const previewSource =
    copyPreview && repo && current?.githubDefaultRepo === repo
      ? {
          appBaseUrl: current?.appBaseUrl ?? null,
          appLoginPath: current?.appLoginPath ?? null,
          appTestEmail: current?.appTestEmail ?? null,
          appTestPasswordCipher: current?.appTestPasswordCipher ?? null,
          previewRolesCipher: current?.previewRolesCipher ?? null,
          previewDevice: current?.previewDevice ?? "desktop",
        }
      : repoPreview
        ? {
            appBaseUrl: repoPreview.appBaseUrl,
            appLoginPath: repoPreview.appLoginPath,
            appTestEmail: repoPreview.appTestEmail,
            appTestPasswordCipher: repoPreview.appTestPasswordCipher,
            previewRolesCipher: repoPreview.previewRolesCipher,
            previewDevice: repoPreview.previewDevice,
          }
        : null;

  const githubCopied = Boolean(copyGithub && current?.githubConnected && current?.githubAccessToken);
  const baseSlug = slugify(name);
  let slug = baseSlug;
  for (let i = 0; i < 5; i++) {
    const exists = await db.company.findUnique({ where: { slug }, select: { id: true } });
    if (!exists) break;
    slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
  }

  const created = await db.company.create({
    data: {
      name,
      slug,
      githubConnected: githubCopied,
      githubLogin: githubCopied ? current?.githubLogin ?? null : null,
      githubAvatarUrl: githubCopied ? current?.githubAvatarUrl ?? null : null,
      githubAccessToken: githubCopied ? current?.githubAccessToken ?? null : null,
      githubRefreshToken: githubCopied ? current?.githubRefreshToken ?? null : null,
      githubTokenExpiresAt: githubCopied ? current?.githubTokenExpiresAt ?? null : null,
      githubDefaultRepo: githubCopied && repo ? repo : null,
      appBaseUrl: previewSource?.appBaseUrl ?? null,
      appLoginPath: previewSource?.appLoginPath ?? null,
      appTestEmail: previewSource?.appTestEmail ?? null,
      appTestPasswordCipher: previewSource?.appTestPasswordCipher ?? null,
      previewRolesCipher: previewSource?.previewRolesCipher ?? null,
      previewDevice: previewSource?.previewDevice ?? "desktop",
    },
  });

  await db.membership.create({
    data: { userId: user.id, companyId: created.id, role: "OWNER" },
  });

  if (githubCopied && repo) {
    await db.repo.create({
      data: { companyId: created.id, fullName: repo, isDefault: true },
    });
    if (previewSource?.appBaseUrl) {
      await db.repoPreview
        .create({
          data: {
            companyId: created.id,
            repoFullName: repo,
            appBaseUrl: previewSource.appBaseUrl,
            appLoginPath: previewSource.appLoginPath,
            appTestEmail: previewSource.appTestEmail,
            appTestPasswordCipher: previewSource.appTestPasswordCipher,
            previewRolesCipher: previewSource.previewRolesCipher,
            previewDevice: previewSource.previewDevice,
          },
        })
        .catch(() => null);
    }
  }

  if (copyJira && currentJira) {
    await db.jiraConnection
      .create({
        data: {
          companyId: created.id,
          baseUrl: currentJira.baseUrl,
          email: currentJira.email,
          apiTokenCipher: currentJira.apiTokenCipher,
          cloudId: currentJira.cloudId,
          authType: currentJira.authType,
          refreshTokenCipher: currentJira.refreshTokenCipher,
          tokenExpiresAt: currentJira.tokenExpiresAt,
        },
      })
      .catch(() => null);
  }

  await setActiveWorkspace(created.id);

  if (githubCopied && repo) {
    const kinds = [
      "sync_code",
      "sync_design",
      "sync_uml",
      "sync_stories",
      "sync_tests",
      "sync_release",
      "sync_bugs",
    ] as const;
    for (const kind of kinds) {
      await enqueueCompanyJob(kind, created.id).catch(() => null);
    }
  }

  revalidatePath("/dashboard");
  revalidatePath("/", "layout");
  return NextResponse.redirect(new URL(`/dashboard?new=${encodeURIComponent(created.name)}`, env.APP_URL), 303);
}
