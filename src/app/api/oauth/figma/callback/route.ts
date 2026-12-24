import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { cookies } from "next/headers";
import { env, features } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL));
  if (!can.manageCompany(user.role) || !features.figmaOAuth) {
    return NextResponse.redirect(new URL("/settings?error=forbidden", env.APP_URL));
  }

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const jar = await cookies();
  const savedState = jar.get("figma_oauth_state")?.value;
  const nextCookie = jar.get("figma_oauth_next")?.value ?? "";
  jar.delete("figma_oauth_state");
  jar.delete("figma_oauth_next");
  const nextPath = safeNext(nextCookie, "/settings");
  const back = (stateValue: string) =>
    `${nextPath}${nextPath.includes("?") ? "&" : "?"}figma=${stateValue}`;

  if (!code || !state || state !== savedState) {
    return NextResponse.redirect(new URL(back("state_mismatch"), env.APP_URL));
  }

  const tokenRes = await fetch("https://www.figma.com/api/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: env.FIGMA_CLIENT_ID,
      client_secret: env.FIGMA_CLIENT_SECRET,
      code,
      redirect_uri: `${env.APP_URL}/api/oauth/figma/callback`,
    }),
  });
  if (!tokenRes.ok) {
    return NextResponse.redirect(new URL(back("token_failed"), env.APP_URL));
  }
  const tokens = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!tokens.access_token) {
    return NextResponse.redirect(new URL(back("token_failed"), env.APP_URL));
  }

  const existing = await db.figmaConnection.findUnique({
    where: { companyId: user.companyId },
    select: { defaultFileKey: true, defaultPrototypeUrl: true },
  });
  const expiresIn = tokens.expires_in ?? 3600;
  const data = {
    tokenCipher: encryptSecret(tokens.access_token),
    authType: "oauth",
    refreshTokenCipher: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
    tokenExpiresAt: new Date(Date.now() + expiresIn * 1000),
  };
  await db.figmaConnection.upsert({
    where: { companyId: user.companyId },
    create: {
      companyId: user.companyId,
      defaultFileKey: existing?.defaultFileKey ?? null,
      defaultPrototypeUrl: existing?.defaultPrototypeUrl ?? null,
      ...data,
    },
    update: data,
  });

  await db.notification
    .updateMany({
      where: { companyId: user.companyId, kind: "integration", title: "Connect Figma", readAt: null },
      data: { readAt: new Date() },
    })
    .catch(() => null);

  return NextResponse.redirect(new URL(back("oauth_connected"), env.APP_URL));
}
