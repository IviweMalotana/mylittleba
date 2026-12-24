import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";

export const dynamic = "force-dynamic";

/**
 * Save the live preview app config for a workspace: the app URL + demo login
 * used by Sync design for real screenshots, and optional role demo accounts.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
  if (!can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/dashboard", env.APP_URL), 303);
  }
  const form = await req.formData();
  const rawUrl = String(form.get("appBaseUrl") ?? "").trim();
  let appBaseUrl: string | null = null;
  if (rawUrl) {
    try {
      const url = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
      appBaseUrl = url.origin;
    } catch {
      appBaseUrl = null;
    }
  }
  const loginPath = String(form.get("appLoginPath") ?? "/login").trim() || "/login";
  const email = String(form.get("appTestEmail") ?? "").trim() || null;
  const passwordInput = String(form.get("appTestPassword") ?? "").trim();

  const rolesInput = String(form.get("roles") ?? "").trim();
  const roles = rolesInput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [role = "", emailPart = "", password = ""] = line.split("|").map((part) => part.trim());
      return { role, email: emailPart, password };
    })
    .filter((row) => row.role && row.email)
    .slice(0, 12);

  const existing = await db.company.findUnique({
    where: { id: user.companyId },
    select: { appTestPasswordCipher: true, githubDefaultRepo: true, previewRolesCipher: true },
  });
  const passwordCipher =
    passwordInput
      ? encryptSecret(passwordInput)
      : appBaseUrl
        ? existing?.appTestPasswordCipher ?? null
        : null;

  const device = String(form.get("device") ?? "desktop") === "mobile" ? "mobile" : "desktop";
  await db.company.update({
    where: { id: user.companyId },
    data: {
      appBaseUrl,
      appLoginPath: appBaseUrl ? loginPath : null,
      appTestEmail: appBaseUrl ? email : null,
      appTestPasswordCipher: passwordCipher,
      previewRolesCipher:
        roles.length > 0
          ? encryptSecret(JSON.stringify(roles))
          : existing?.previewRolesCipher ?? null,
      previewDevice: device,
    },
  });

  // Remember this config against the current repo so switching repos and back
  // restores it automatically.
  const { savePreviewForRepo } = await import("@/lib/preview-config");
  await savePreviewForRepo(user.companyId, existing?.githubDefaultRepo ?? null);

  // The old design output may have been captured against a different URL.
  await db.workspaceOutput
    .updateMany({
      where: { companyId: user.companyId, kind: "design" },
      data: {
        status: "idle",
        progress: 0,
        summary: "",
        content: "",
        dataJson: "",
        sourceSha: "",
        changeLabel: "",
        error: null,
        startedAt: null,
        finishedAt: null,
      },
    })
    .catch(() => null);

  revalidatePath("/dashboard");
  revalidatePath("/workspace/outputs/design");
  const nextRaw = String(form.get("next") ?? "/dashboard");
  const next = safeNext(nextRaw, "/dashboard");
  return NextResponse.redirect(new URL(`${next}?preview=saved#connectors`, env.APP_URL), 303);
}
