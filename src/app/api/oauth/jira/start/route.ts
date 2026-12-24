import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { cookies } from "next/headers";
import crypto from "crypto";
import { env, features } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";

/**
 * Kick off Jira OAuth 2.0 (Atlassian 3LO). The user approves access on
 * Atlassian, then the callback stores encrypted access/refresh tokens.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL));
  if (!can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/settings?error=forbidden", env.APP_URL));
  }
  if (!features.jiraOAuth) {
    return NextResponse.redirect(new URL("/integrations/jira?error=oauth_not_configured", env.APP_URL));
  }

  const nextParam = req.nextUrl.searchParams.get("next") ?? "";
  const next = safeNext(nextParam, "");
  const jar = await cookies();
  if (next) {
    jar.set("jira_oauth_next", next, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 600,
    });
  } else {
    jar.delete("jira_oauth_next");
  }

  const state = crypto.randomBytes(16).toString("hex");
  jar.set("jira_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });

  const authorize = new URL("https://auth.atlassian.com/authorize");
  authorize.searchParams.set("audience", "api.atlassian.com");
  authorize.searchParams.set("client_id", env.JIRA_CLIENT_ID);
  authorize.searchParams.set("scope", "offline_access read:jira-work write:jira-work read:jira-user");
  authorize.searchParams.set("redirect_uri", `${env.APP_URL}/api/oauth/jira/callback`);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("prompt", "consent");

  return NextResponse.redirect(authorize);
}
