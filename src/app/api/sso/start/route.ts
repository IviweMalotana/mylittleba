import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { env } from "@/lib/env";
import { safeNext } from "@/lib/safe-next";
import { isSsoProduct, signSsoTicket, type SsoProduct } from "@/lib/console/sso";
import { auditEvent } from "@/lib/audit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The only authenticated entry point into another product.
 *
 * Requires a signed-in platform admin, mints a 2-minute product-scoped ticket
 * and redirects. Product links in the console point here, so no product is
 * reachable from the console without this check.
 */
function targetFor(product: SsoProduct, ticket: string, next: string): string {
  const encoded = encodeURIComponent(ticket);
  const after = encodeURIComponent(next);
  switch (product) {
    case "MyLittleBA":
      return `${env.BA_APP_URL.replace(/\/$/, "")}/api/sso?ticket=${encoded}&next=${after}`;
    case "sales":
      return `${env.SALES_APP_URL.replace(/\/$/, "")}/api/sso?ticket=${encoded}&next=${after}`;
    case "bdp":
      return `${env.BDP_API_URL.replace(/\/$/, "")}/api/auth/sso?ticket=${encoded}&next=${after}`;
    case "scam":
      return `${env.SCAM_APP_URL.replace(/\/$/, "")}/api/auth/sso?ticket=${encoded}&next=${after}`;
  }
}

const DEFAULT_NEXT: Record<SsoProduct, string> = {
  MyLittleBA: "/dashboard",
  sales: "/app",
  bdp: "/",
  scam: "/account",
};

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || !user.isPlatformAdmin) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (!user.mfaEnabledAt) {
    return NextResponse.redirect(new URL("/console/login/mfa-setup", request.url));
  }

  const url = new URL(request.url);
  const product = url.searchParams.get("product");
  if (!isSsoProduct(product)) {
    return NextResponse.json({ error: "unknown product" }, { status: 400 });
  }

  if (!env.CONSOLE_SSO_SECRET) {
    return NextResponse.json(
      { error: "single sign-on is not configured" },
      { status: 503 }
    );
  }

  const ticket = signSsoTicket({
    secret: env.CONSOLE_SSO_SECRET,
    email: user.email,
    name: user.name ?? undefined,
    product,
  });

  await auditEvent({
    companyId: user.companyId,
    actorId: user.id,
    actorEmail: user.email,
    action: "sso.start",
    target: product,
    metadata: { product },
  });

  return NextResponse.redirect(
    targetFor(product, ticket, safeNext(url.searchParams.get("next"), DEFAULT_NEXT[product]))
  );
}
