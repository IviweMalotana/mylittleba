import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { cookies } from "next/headers";
import crypto from "crypto";
import { env, features } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";

/**
 * Kick off Figma OAuth. The user approves read access on Figma, then the
 * callback stores the encrypted token and the user picks the single file link.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL));
  if (!can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/settings?error=forbidden", env.APP_URL));
  }
  if (!features.figmaOAuth) {
    return NextResponse.redirect(new URL("/settings?figma=oauth_not_configured", env.APP_URL));
  }

  const nextParam = req.nextUrl.searchParams.get("next") ?? "";
  const next = safeNext(nextParam, "");
  const jar = await cookies();
  if (next) {
    jar.set("figma_oauth_next", next, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 600,
    });
  } else {
    jar.delete("figma_oauth_next");
  }

  const state = crypto.randomBytes(16).toString("hex");
  jar.set("figma_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });

  const authorize = new URL("https://www.figma.com/oauth");
  authorize.searchParams.set("client_id", env.FIGMA_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", `${env.APP_URL}/api/oauth/figma/callback`);
  authorize.searchParams.set("scope", "file_read");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("response_type", "code");

  return NextResponse.redirect(authorize);
}
