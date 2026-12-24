import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { cookies } from "next/headers";
import { env, features } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";

interface AccessibleResource {
  id: string;
  url: string;
  name?: string;
}

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL));
  if (!can.manageCompany(user.role) || !features.jiraOAuth) {
    return NextResponse.redirect(new URL("/settings?error=forbidden", env.APP_URL));
  }

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const jar = await cookies();
  const savedState = jar.get("jira_oauth_state")?.value;
  const nextCookie = jar.get("jira_oauth_next")?.value ?? "";
  jar.delete("jira_oauth_state");
  jar.delete("jira_oauth_next");
  const nextPath = safeNext(nextCookie, "/integrations/jira");
  const back = (stateValue: string) =>
    `${nextPath}${nextPath.includes("?") ? "&" : "?"}jira=${stateValue}`;

  if (!code || !state || state !== savedState) {
    return NextResponse.redirect(new URL(back("state_mismatch"), env.APP_URL));
  }

  const tokenRes = await fetch("https://auth.atlassian.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: env.JIRA_CLIENT_ID,
      client_secret: env.JIRA_CLIENT_SECRET,
      code,
      redirect_uri: `${env.APP_URL}/api/oauth/jira/callback`,
    }),
  });
  if (!tokenRes.ok) {
    return NextResponse.redirect(new URL(back("token_failed"), env.APP_URL));
  }
  const tokens = (await tokenRes.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };

  const resourcesRes = await fetch("https://api.atlassian.com/oauth/token/accessible-resources", {
    headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: "application/json" },
  });
  if (!resourcesRes.ok) {
    return NextResponse.redirect(new URL(back("resources_failed"), env.APP_URL));
  }
  const resources = (await resourcesRes.json()) as AccessibleResource[];
  const existing = await db.jiraConnection.findUnique({
    where: { companyId: user.companyId },
    select: { baseUrl: true, cloudId: true },
  });
  const site =
    resources.find((r) => existing?.cloudId && r.id === existing.cloudId) ??
    resources.find((r) => existing?.baseUrl && r.url === existing.baseUrl) ??
    resources[0];
  if (!site) {
    return NextResponse.redirect(new URL(back("no_site"), env.APP_URL));
  }

  let email = user.email;
  try {
    const meRes = await fetch(`https://api.atlassian.com/ex/jira/${site.id}/rest/api/3/myself`, {
      headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: "application/json" },
    });
    if (meRes.ok) {
      const me = (await meRes.json()) as { emailAddress?: string };
      if (me.emailAddress) email = me.emailAddress;
    }
  } catch {
    // Keep the workspace user's email as a display fallback.
  }

  const expiresIn = tokens.expires_in ?? 3600;
  await db.jiraConnection.upsert({
    where: { companyId: user.companyId },
    create: {
      companyId: user.companyId,
      baseUrl: site.url,
      email,
      apiTokenCipher: encryptSecret(tokens.access_token),
      refreshTokenCipher: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
      tokenExpiresAt: new Date(Date.now() + expiresIn * 1000),
      cloudId: site.id,
      authType: "oauth",
    },
    update: {
      baseUrl: site.url,
      email,
      apiTokenCipher: encryptSecret(tokens.access_token),
      refreshTokenCipher: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null,
      tokenExpiresAt: new Date(Date.now() + expiresIn * 1000),
      cloudId: site.id,
      authType: "oauth",
    },
  });

  await db.notification
    .updateMany({
      where: { companyId: user.companyId, kind: "integration", title: "Connect Jira", readAt: null },
      data: { readAt: new Date() },
    })
    .catch(() => null);

  return NextResponse.redirect(new URL(back("connected"), env.APP_URL));
}
