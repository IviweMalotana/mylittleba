import { env, features } from "./env";
import { decryptSecret, encryptSecret } from "./crypto";

export interface FigmaAuthRow {
  tokenCipher: string;
  authType?: string;
  refreshTokenCipher?: string | null;
  tokenExpiresAt?: Date | null;
  companyId?: string;
}

/** Auth headers for the Figma REST API (OAuth bearer or personal token). */
export async function figmaHeaders(row: FigmaAuthRow): Promise<Record<string, string>> {
  const token = decryptSecret(row.tokenCipher) ?? row.tokenCipher;
  if (row.authType !== "oauth") {
    return { "X-Figma-Token": token };
  }

  const refreshToken = row.refreshTokenCipher
    ? decryptSecret(row.refreshTokenCipher) ?? row.refreshTokenCipher
    : null;
  const expires = row.tokenExpiresAt ? row.tokenExpiresAt.getTime() : 0;
  if (refreshToken && expires - Date.now() < 60_000 && features.figmaOAuth) {
    try {
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: env.FIGMA_CLIENT_ID,
        client_secret: env.FIGMA_CLIENT_SECRET,
      });
      const res = await fetch("https://www.figma.com/api/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      if (res.ok) {
        const tokens = (await res.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
        };
        if (tokens.access_token) {
          const nextRefresh = tokens.refresh_token || refreshToken;
          const nextExpires = new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000);
          if (row.companyId) {
            const { db } = await import("./db");
            await db.figmaConnection
              .update({
                where: { companyId: row.companyId },
                data: {
                  tokenCipher: encryptSecret(tokens.access_token),
                  refreshTokenCipher: encryptSecret(nextRefresh),
                  tokenExpiresAt: nextExpires,
                },
              })
              .catch(() => null);
          }
          return { Authorization: `Bearer ${tokens.access_token}` };
        }
      }
    } catch {
      // Fall back to the existing token; the API call will surface expiry.
    }
  }
  return { Authorization: `Bearer ${token}` };
}
