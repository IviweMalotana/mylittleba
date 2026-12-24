import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { cookies } from "next/headers";
import { env, features } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";

/**
 * GitHub OAuth callback: verify state, exchange the code for an access token,
 * look up the connected account's login, and store both on the company.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL));
  if (!can.manageCompany(user.role) || !features.github) {
    return NextResponse.redirect(new URL("/settings?error=forbidden", env.APP_URL));
  }

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const savedState = (await cookies()).get("gh_oauth_state")?.value;
  (await cookies()).delete("gh_oauth_state");

  if (!code || !state || state !== savedState) {
    return NextResponse.redirect(new URL("/settings?error=oauth_state", env.APP_URL));
  }

  try {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: `${env.APP_URL}/api/oauth/github/callback`,
      }),
    });
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!tokenJson.access_token) {
      return NextResponse.redirect(
        new URL(`/settings?error=${tokenJson.error ?? "token_exchange"}`, env.APP_URL)
      );
    }

    const meRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        Accept: "application/vnd.github+json",
      },
    });
    const me = (await meRes.json()) as { login?: string; avatar_url?: string };

    await db.company.update({
      where: { id: user.companyId },
      data: {
        githubConnected: true,
        githubLogin: me.login ?? null,
        githubAvatarUrl: me.avatar_url ?? null,
        githubAccessToken: encryptSecret(tokenJson.access_token), // encrypted at rest
        githubRefreshToken: tokenJson.refresh_token
          ? encryptSecret(tokenJson.refresh_token)
          : null,
        githubTokenExpiresAt: tokenJson.expires_in
          ? new Date(Date.now() + tokenJson.expires_in * 1000)
          : null,
      },
    });

    await db.notification
      .updateMany({
        where: { companyId: user.companyId, kind: "integration", title: "Connect GitHub", readAt: null },
        data: { readAt: new Date() },
      })
      .catch(() => null);
    const nextCookie = (await cookies()).get("gh_oauth_next")?.value ?? "";
    (await cookies()).delete("gh_oauth_next");
    const nextPath = safeNext(nextCookie, "/settings");
    const destination = `${nextPath}${nextPath.includes("?") ? "&" : "?"}connected=1`;
    return NextResponse.redirect(new URL(destination, env.APP_URL));
  } catch {
    return NextResponse.redirect(new URL("/settings?error=oauth_failed", env.APP_URL));
  }
}
