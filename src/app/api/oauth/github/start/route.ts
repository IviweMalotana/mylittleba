import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { cookies } from "next/headers";
import crypto from "crypto";
import { env, features } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";

/**
 * Kick off the GitHub OAuth web flow. We store a random `state` in a cookie to
 * defend against CSRF and verify it on callback. An optional `next` path lets
 * onboarding come back to itself after connecting.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL));
  if (!can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/settings?error=forbidden", env.APP_URL));
  }
  if (!features.github) {
    return NextResponse.redirect(new URL("/settings?error=github_not_configured", env.APP_URL));
  }

  const nextParam = req.nextUrl.searchParams.get("next") ?? "";
  const next = safeNext(nextParam, "");
  if (next) {
    (await cookies()).set("gh_oauth_next", next, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 600,
    });
  } else {
    (await cookies()).delete("gh_oauth_next");
  }

  const state = crypto.randomBytes(16).toString("hex");
  (await cookies()).set("gh_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });

  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorize.searchParams.set(
    "redirect_uri",
    `${env.APP_URL}/api/oauth/github/callback`
  );
  authorize.searchParams.set("scope", "repo read:user");
  authorize.searchParams.set("state", state);

  return NextResponse.redirect(authorize.toString());
}
