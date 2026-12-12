import { NextResponse, type NextRequest } from "next/server";
import { isConsoleHost } from "@/lib/console/host";

/**
 * Serve the platform console from its own hostname in the same deployment.
 *
 * When `CONSOLE_HOST` is set, every page on that host is the console or its
 * login; the BA app is not reachable there. The session cookie is host-only,
 * so the console has its own sign-in. On any other host this is a no-op.
 *
 * The middleware also:
 *  - refreshes the idle-timeout marker for signed-in requests (the JWT caps the
 *    session at 7 days; `MyLittleBA_active` caps inactivity at 12 hours), and
 *  - issues a per-request CSP nonce so `script-src` can be locked down without
 *    `unsafe-inline`.
 */

const PRODUCTION = process.env.NODE_ENV === "production";
const SECURE_COOKIES = PRODUCTION && process.env.COOKIE_INSECURE !== "1";
const ACTIVE_COOKIE = SECURE_COOKIES ? "__Host-mylittleba_active" : "mylittleba_active";
const TOUCH_INTERVAL_MS = 60 * 1000;
const SESSION_NAMES = PRODUCTION
  ? ["__Host-mylittleba_session", "mylittleba_session", "__Host-baton_session", "baton_session"]
  : ["mylittleba_session", "baton_session", "MyLittleBA_session"];

function withActivity(request: NextRequest, response: NextResponse): NextResponse {
  const hasSession = SESSION_NAMES.some((name) => request.cookies.get(name)?.value);
  if (!hasSession) return response;

  const current = Number(request.cookies.get(ACTIVE_COOKIE)?.value ?? NaN);
  if (Number.isFinite(current) && Date.now() - current < TOUCH_INTERVAL_MS) {
    return response;
  }
  response.cookies.set(ACTIVE_COOKIE, String(Date.now()), {
    httpOnly: true,
    sameSite: "lax",
    secure: SECURE_COOKIES,
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
  return response;
}

/**
 * Reject a state-changing browser request whose Origin is another host.
 *
 * Server Actions already compare Origin, but custom route handlers (upload,
 * live capture, export) do not. Requests without an Origin (webhooks, CLI,
 * server-to-server) are unaffected; SameSite=Lax still guards the cookie.
 */
function crossOriginRejected(request: NextRequest): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  if (request.headers.get("x-github-event") || request.headers.get("x-paystack-signature")) {
    return false;
  }
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const originHost = new URL(origin).host;
    const host =
      request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
    return originHost !== host;
  } catch {
    return true;
  }
}

function isDocumentRequest(request: NextRequest, pathname: string): boolean {
  if (pathname.startsWith("/api") || pathname.startsWith("/_next")) return false;
  const dest = request.headers.get("sec-fetch-dest");
  if (dest && dest !== "document" && dest !== "iframe" && dest !== "empty") return false;
  return true;
}

function nonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function contentSecurityPolicy(requestNonce: string): string {
  // Local development talks to its own HTTP origin and the HMR websocket.
  const localDev =
    PRODUCTION
      ? ""
      : " http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${requestNonce}' 'strict-dynamic'`,
    // Next injects inline styles for critical CSS; a nonce cannot cover them all.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' https:${localDev}`,
    "frame-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
}

/** Forward a request with the nonce + CSP so Next can stamp its scripts. */
function withNonce(
  request: NextRequest,
  build: (headers: Headers) => NextResponse
): NextResponse {
  const requestNonce = nonce();
  const csp = contentSecurityPolicy(requestNonce);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", requestNonce);
  headers.set("Content-Security-Policy", csp);
  const response = build(headers);
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export function middleware(request: NextRequest) {
  if (crossOriginRejected(request)) {
    return NextResponse.json({ error: "cross_origin_rejected" }, { status: 403 });
  }

  const { pathname } = request.nextUrl;
  // Only GET documents need the nonce rewrite. Server actions and uploads are
  // POSTs and must keep their original headers (including the session cookie).
  const documentRequest =
    request.method === "GET" && isDocumentRequest(request, pathname);

  if (!isConsoleHost(request.headers.get("host"))) {
    const response = documentRequest
      ? withNonce(request, (headers) => NextResponse.next({ request: { headers } }))
      : NextResponse.next();
    return withActivity(request, response);
  }

  if (
    pathname.startsWith("/console") ||
    pathname.startsWith("/api") ||
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico"
  ) {
    const response = documentRequest
      ? withNonce(request, (headers) => NextResponse.next({ request: { headers } }))
      : NextResponse.next();
    return withActivity(request, response);
  }

  const url = request.nextUrl.clone();

  if (pathname === "/login") {
    url.pathname = "/console/login";
  } else if (pathname === "/login/mfa") {
    url.pathname = "/console/login/mfa";
  } else {
    // Only the console exists on this host. Anything else lands on it rather
    // than exposing the BA workspace behind a shared cookie.
    url.pathname = "/console";
  }

  const response = withNonce(request, (headers) =>
    NextResponse.rewrite(url, { request: { headers } })
  );
  return withActivity(request, response);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
