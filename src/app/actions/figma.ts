"use server";

import { revalidatePath } from "next/cache";
import { safeNext } from "@/lib/safe-next";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/guards";
import { can } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto";
import { startBaseline } from "@/lib/baseline/runner";

/**
 * Company-level Figma connection. The token is verified against the file before
 * it is stored, then encrypted at rest. A project can override the file via
 * Project.figmaFileKey; the token stays company-level.
 */
function fileKeyFrom(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  const match = value.match(/\/(?:file|design)\/([A-Za-z0-9]+)/);
  if (match) return match[1];
  return /^[A-Za-z0-9]+$/.test(value) ? value : "";
}

export async function connectFigma(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) return;

  const fileKey = fileKeyFrom(String(formData.get("file") ?? ""));
  const prototypeUrl = String(formData.get("prototype") ?? "").trim() || null;
  const tokenInput = String(formData.get("token") ?? "").trim();
  const nextRaw = String(formData.get("next") ?? "");
  const base = safeNext(nextRaw, "/settings");
  const back = (state: string) =>
    `${base}${base.includes("?") ? "&" : "?"}figma=${state}`;

  if (!fileKey) {
    redirect(back("file-required"));
  }

  const existing = await db.figmaConnection.findUnique({
    where: { companyId: user.companyId },
  });
  const token = tokenInput || (existing ? null : "");
  if (!token) {
    // Existing token (personal or OAuth) with a new file: verify against it.
    if (!existing) redirect(back("token-required"));
    const { figmaHeaders } = await import("@/lib/figma-auth");
    const response = await fetch(`https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}`, {
      headers: await figmaHeaders({ ...existing, companyId: user.companyId }),
    });
    if (!response.ok) redirect(back("invalid"));
    await db.figmaConnection.update({
      where: { companyId: user.companyId },
      data: { defaultFileKey: fileKey, defaultPrototypeUrl: prototypeUrl },
    });
  } else {
    const response = await fetch(`https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}`, {
      headers: { "X-Figma-Token": token },
    });
    if (!response.ok) redirect(back("invalid"));
    await db.figmaConnection.upsert({
      where: { companyId: user.companyId },
      create: {
        companyId: user.companyId,
        tokenCipher: encryptSecret(token),
        authType: "token",
        defaultFileKey: fileKey,
        defaultPrototypeUrl: prototypeUrl,
      },
      update: {
        tokenCipher: encryptSecret(token),
        authType: "token",
        refreshTokenCipher: null,
        tokenExpiresAt: null,
        defaultFileKey: fileKey,
        defaultPrototypeUrl: prototypeUrl,
      },
    });
  }

  // Refresh the baseline so Figma is learned in the same run the user watches.
  try {
    const company = await db.company.findUnique({
      where: { id: user.companyId },
      select: { githubConnected: true, githubDefaultRepo: true },
    });
    if (company?.githubConnected && company.githubDefaultRepo) {
      await startBaseline(user.companyId, {
        repo: company.githubDefaultRepo,
        projectId: null,
      });
      revalidatePath("/connections");
    }
  } catch {
    // The connection is saved; the user can run the baseline manually.
  }

  await db.notification
    .updateMany({
      where: { companyId: user.companyId, kind: "integration", title: "Connect Figma", readAt: null },
      data: { readAt: new Date() },
    })
    .catch(() => null);
  revalidatePath("/connections");
  revalidatePath("/settings");
  redirect(back("connected"));
}

export async function disconnectFigma(): Promise<void> {
  const user = await requireUser();
  if (!can.manageCompany(user.role)) return;
  await db.figmaConnection
    .delete({ where: { companyId: user.companyId } })
    .catch(() => null);
  revalidatePath("/connections");
  redirect("/settings?figma=disconnected");
}
