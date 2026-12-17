import { db } from "./db";
import { decryptSecret, encryptSecret } from "./crypto";
import { env, features } from "./env";

/**
 * GitHub OAuth user tokens can expire (8 hours by default for newer apps).
 * Return a usable token for the workspace, silently refreshing it with the
 * stored refresh token when it is close to expiry.
 */
export async function getCompanyGithubToken(companyId: string): Promise<string | null> {
  const company = await db.company.findUnique({
    where: { id: companyId },
    select: {
      githubAccessToken: true,
      githubRefreshToken: true,
      githubTokenExpiresAt: true,
    },
  });
  if (!company?.githubAccessToken) return null;
  const token = decryptSecret(company.githubAccessToken);
  if (!token) return null;

  const refreshToken = company.githubRefreshToken
    ? decryptSecret(company.githubRefreshToken)
    : null;
  const expiresAt = company.githubTokenExpiresAt?.getTime() ?? 0;
  const needsRefresh =
    Boolean(refreshToken) &&
    features.github &&
    (!expiresAt || expiresAt - Date.now() < 120_000);
  if (!needsRefresh || !refreshToken) return token;

  try {
    const res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    });
    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) return token;
    const nextRefresh = json.refresh_token || refreshToken;
    await db.company.update({
      where: { id: companyId },
      data: {
        githubAccessToken: encryptSecret(json.access_token),
        githubRefreshToken: encryptSecret(nextRefresh),
        githubTokenExpiresAt: json.expires_in
          ? new Date(Date.now() + json.expires_in * 1000)
          : null,
      },
    });
    return json.access_token;
  } catch {
    return token;
  }
}
