import { db } from "./db";

interface PreviewConfig {
  appBaseUrl: string | null;
  appLoginPath: string | null;
  appTestEmail: string | null;
  appTestPasswordCipher: string | null;
  previewRolesCipher: string | null;
  previewDevice: string;
}

const COMPANY_PREVIEW_SELECT = {
  githubDefaultRepo: true,
  appBaseUrl: true,
  appLoginPath: true,
  appTestEmail: true,
  appTestPasswordCipher: true,
  previewRolesCipher: true,
  previewDevice: true,
} as const;

/** Remember the current workspace preview config under the given repository. */
export async function savePreviewForRepo(companyId: string, repoFullName: string | null): Promise<void> {
  if (!repoFullName) return;
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: COMPANY_PREVIEW_SELECT,
  });
  if (!company?.appBaseUrl) return;
  await db.repoPreview
    .upsert({
      where: { companyId_repoFullName: { companyId, repoFullName } },
      create: {
        companyId,
        repoFullName,
        appBaseUrl: company.appBaseUrl,
        appLoginPath: company.appLoginPath,
        appTestEmail: company.appTestEmail,
        appTestPasswordCipher: company.appTestPasswordCipher,
        previewRolesCipher: company.previewRolesCipher,
        previewDevice: company.previewDevice,
      },
      update: {
        appBaseUrl: company.appBaseUrl,
        appLoginPath: company.appLoginPath,
        appTestEmail: company.appTestEmail,
        appTestPasswordCipher: company.appTestPasswordCipher,
        previewRolesCipher: company.previewRolesCipher,
        previewDevice: company.previewDevice,
      },
    })
    .catch(() => null);
}

/** Restore the preview config remembered for a repository (or clear it). */
export async function restorePreviewForRepo(
  companyId: string,
  repoFullName: string | null
): Promise<void> {
  const row = repoFullName
    ? await db.repoPreview
        .findUnique({
          where: { companyId_repoFullName: { companyId, repoFullName } },
        })
        .catch(() => null)
    : null;
  await db.company
    .update({
      where: { id: companyId },
      data: row
        ? {
            appBaseUrl: row.appBaseUrl,
            appLoginPath: row.appLoginPath,
            appTestEmail: row.appTestEmail,
            appTestPasswordCipher: row.appTestPasswordCipher,
            previewRolesCipher: row.previewRolesCipher,
            previewDevice: row.previewDevice,
          }
        : {
            appBaseUrl: null,
            appLoginPath: null,
            appTestEmail: null,
            appTestPasswordCipher: null,
            previewRolesCipher: null,
            previewDevice: "desktop",
          },
    })
    .catch(() => null);
}

/** If preview config was cleared on repo switch, try restoring it from storage. */
export async function ensurePreviewRestored(companyId: string): Promise<PreviewConfig | null> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: COMPANY_PREVIEW_SELECT,
  });
  if (!company) return null;
  if (company.appBaseUrl) {
    return company;
  }
  if (company.githubDefaultRepo) {
    const row = await db.repoPreview
      .findUnique({
        where: {
          companyId_repoFullName: {
            companyId,
            repoFullName: company.githubDefaultRepo,
          },
        },
      })
      .catch(() => null);
    if (row) {
      await db.company
        .update({
          where: { id: companyId },
          data: {
            appBaseUrl: row.appBaseUrl,
            appLoginPath: row.appLoginPath,
            appTestEmail: row.appTestEmail,
            appTestPasswordCipher: row.appTestPasswordCipher,
            previewRolesCipher: row.previewRolesCipher,
            previewDevice: row.previewDevice,
          },
        })
        .catch(() => null);
      return {
        ...company,
        appBaseUrl: row.appBaseUrl,
        appLoginPath: row.appLoginPath,
        appTestEmail: row.appTestEmail,
        appTestPasswordCipher: row.appTestPasswordCipher,
        previewRolesCipher: row.previewRolesCipher,
        previewDevice: row.previewDevice,
      };
    }
  }
  return company;
}
