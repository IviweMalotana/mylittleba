import { cookies } from "next/headers";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { env } from "./env";
import { db } from "./db";
import type { Role } from "./domain";
import { isPlatformAdmin } from "./platform-admin";

const PRODUCTION = process.env.NODE_ENV === "production";
/**
 * `__Host-` cookies are origin-locked: secure, path=/, no Domain. Production
 * uses the prefixed name. The pre-rename cookie names are still read so nobody
 * is logged out by the rename; they can be dropped after a release cycle.
 */
const SECURE_COOKIES = PRODUCTION && process.env.COOKIE_INSECURE !== "1";
const SESSION_COOKIE = SECURE_COOKIES
  ? "__Host-mylittleba_session"
  : "mylittleba_session";
const SESSION_COOKIE_LEGACY = PRODUCTION
  ? ["__Host-baton_session", "baton_session", "baton_session"]
  : ["baton_session", "MyLittleBA_session"];
const ACTIVE_COOKIE = SECURE_COOKIES
  ? "__Host-mylittleba_active"
  : "mylittleba_active";
const WORKSPACE_COOKIE = SECURE_COOKIES
  ? "__Host-mylittleba_workspace"
  : "mylittleba_workspace";

/** Absolute session lifetime (JWT + cookie). */
const SESSION_MAX_SECONDS = 60 * 60 * 24 * 7;
/** Idle timeout: a session unused for this long is rejected. */
const IDLE_SECONDS = 60 * 60 * 12;

const ISSUER = "mylittleba";
const AUDIENCE = "mylittleba-web";

const secret = new TextEncoder().encode(env.AUTH_SECRET);

export interface SessionPayload {
  userId: string;
  email: string;
  /** Session version at issue time; a mismatch revokes the cookie. */
  sv?: number;
  /** Active company at issue time; used by the tenant-scoped data layer. */
  companyId?: string;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(
  password: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function createSession(payload: SessionPayload): Promise<void> {
  const user = await db.user.findUnique({
    where: { id: payload.userId },
    select: {
      sessionVersion: true,
      memberships: { select: { companyId: true }, take: 1 },
    },
  });
  const token = await new SignJWT({
    ...payload,
    companyId: payload.companyId ?? user?.memberships[0]?.companyId,
    sv: user?.sessionVersion ?? 0,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secret);

  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: SECURE_COOKIES,
    path: "/",
    maxAge: SESSION_MAX_SECONDS,
  });
  // Outside production keep writing the pre-rename cookie for local scripts.
  // Production writes only the origin-locked `__Host-` session cookie; old
  // legacy cookies remain readable until they expire, but new sessions cannot
  // be shadowed by a non-__Host cookie.
  if (!PRODUCTION) {
    (await cookies()).set("baton_session", token, {
      httpOnly: true,
      sameSite: "lax",
      secure: SECURE_COOKIES,
      path: "/",
      maxAge: SESSION_MAX_SECONDS,
    });
  }
  (await cookies()).set(ACTIVE_COOKIE, String(Date.now()), {
    httpOnly: true,
    sameSite: "lax",
    secure: SECURE_COOKIES,
    path: "/",
    maxAge: SESSION_MAX_SECONDS,
  });
}

/* ---------------------------------------------------------------- MFA gate */

const MFA_COOKIE = "mylittleba_mfa";
const MFA_COOKIE_LEGACY = "baton_mfa";

/** Short-lived proof that the password step passed, awaiting a TOTP code. */
export async function createMfaPending(userId: string): Promise<void> {
  const token = await new SignJWT({ userId, purpose: "mfa" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
  (await cookies()).set(MFA_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: SECURE_COOKIES,
    // Covers both the product MFA page (/login/mfa) and the console's own
    // (/console/login/mfa). A path of "/login" would never reach the console.
    path: "/",
    maxAge: 60 * 10,
  });
}

export async function readMfaPending(): Promise<string | null> {
  const store = await cookies();
  const token = store.get(MFA_COOKIE)?.value ?? store.get(MFA_COOKIE_LEGACY)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret);
    if (payload.purpose !== "mfa" || typeof payload.userId !== "string") return null;
    return payload.userId;
  } catch {
    return null;
  }
}

export async function clearMfaPending(): Promise<void> {
  const store = await cookies();
  store.delete(MFA_COOKIE);
  store.delete(MFA_COOKIE_LEGACY);
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  // Expire every cookie explicitly with the same attributes used when they
  // were set. `__Host-` cookies (and cookies set with `Secure`) are ignored by
  // browsers when a deletion omits `Secure`, so delete(name) alone can leave
  // the session valid in production.
  const expired = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: SECURE_COOKIES,
    path: "/",
    maxAge: 0,
  };
  store.set(SESSION_COOKIE, "", expired);
  for (const name of SESSION_COOKIE_LEGACY) store.set(name, "", expired);
  store.set(ACTIVE_COOKIE, "", expired);
  store.set(WORKSPACE_COOKIE, "", expired);
}

/** Switch the active workspace for this session (must be a member). */
export async function setActiveWorkspace(companyId: string): Promise<boolean> {
  const session = await readSession();
  if (!session) return false;
  const membership = await db.membership.findUnique({
    where: { userId_companyId: { userId: session.userId, companyId } },
    select: { id: true },
  });
  if (!membership) return false;
  (await cookies()).set(WORKSPACE_COOKIE, companyId, {
    httpOnly: true,
    sameSite: "lax",
    secure: SECURE_COOKIES,
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
  return true;
}

export async function readSession(): Promise<SessionPayload | null> {
  const store = await cookies();
  let token = store.get(SESSION_COOKIE)?.value;
  for (const name of SESSION_COOKIE_LEGACY) {
    if (token) break;
    token = store.get(name)?.value;
  }
  if (!token) return null;
  try {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, secret, {
        issuer: ISSUER,
        audience: AUDIENCE,
      }));
    } catch {
      // Session issued before issuer/audience were added: accept it until it
      // expires, then every new session is constrained.
      ({ payload } = await jwtVerify(token, secret));
    }

    // Idle timeout. The active cookie is refreshed by middleware on use; a
    // session untouched for 12 hours is rejected even inside the 7-day window.
    const activeRaw = store.get(ACTIVE_COOKIE)?.value;
    const activeAt = activeRaw ? Number(activeRaw) : NaN;
    if (Number.isFinite(activeAt) && Date.now() - activeAt > IDLE_SECONDS * 1000) {
      return null;
    }

    return {
      userId: payload.userId as string,
      email: payload.email as string,
      sv: typeof payload.sv === "number" ? payload.sv : 0,
      companyId:
        typeof payload.companyId === "string" ? payload.companyId : undefined,
    };
  } catch {
    return null;
  }
}

/** Full current-user context including the active company membership. */
export interface CurrentUser {
  id: string;
  email: string;
  name: string | null;
  companyId: string;
  companyName: string;
  companySlug: string;
  role: Role;
  isPlatformAdmin: boolean;
  mfaEnabledAt: Date | null;
}

/**
 * Resolves the signed-in user and their (first) company membership. Returns
 * null when unauthenticated or the user belongs to no company.
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const session = await readSession();
  if (!session) return null;

  const user = await db.user.findUnique({
    where: { id: session.userId },
    include: { memberships: { include: { company: true } } },
  });
  if (!user || user.memberships.length === 0) return null;

  // A bumped session version invalidates every cookie issued before it.
  if ((session.sv ?? 0) !== (user.sessionVersion ?? 0)) return null;

  const store = await cookies();
  const workspaceId = store.get(WORKSPACE_COOKIE)?.value;
  const membership =
    (workspaceId
      ? user.memberships.find((item) => item.companyId === workspaceId)
      : null) ?? user.memberships[0];
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    companyId: membership.companyId,
    companyName: membership.company.name,
    companySlug: membership.company.slug,
    role: membership.role as Role,
    isPlatformAdmin: isPlatformAdmin({
      email: user.email,
      isPlatformAdmin: user.isPlatformAdmin,
    }),
    mfaEnabledAt: user.mfaEnabledAt,
  };
}

/**
 * Role helpers — keep authorization checks readable at call sites.
 *
 * The role union is defined in `src/lib/domain.ts`. Owners/admins can manage
 * the workspace; the delivery roles (BA, product, developer, QA) can run the
 * pipeline and verification. Legacy `COLLABORATOR` rows keep working because
 * they pre-date the expanded role set.
 */
const MANAGER_ROLES: Role[] = ["OWNER", "ADMIN"];
const PIPELINE_ROLES: Role[] = [
  ...MANAGER_ROLES,
  "BA",
  "PRODUCT",
  "DEVELOPER",
  "QA",
  "COLLABORATOR", // legacy role kept for existing memberships
];
const VERIFICATION_ROLES: Role[] = [
  ...MANAGER_ROLES,
  "BA",
  "DEVELOPER",
  "QA",
  "COLLABORATOR",
];
const PRODUCT_ROLES: Role[] = [...MANAGER_ROLES, "BA", "PRODUCT"];

function hasRole(roles: Role[], role: Role): boolean {
  return roles.includes(role);
}

export const can = {
  manageMembers: (role: Role) => hasRole(MANAGER_ROLES, role),
  manageCompany: (role: Role) => hasRole(MANAGER_ROLES, role),
  /** Own or shape the product/requirements side of the pipeline. */
  manageProduct: (role: Role) => hasRole(PRODUCT_ROLES, role),
  runPipeline: (role: Role) => hasRole(PIPELINE_ROLES, role),
  /** Run acceptance / bug-fix / regression verification. */
  runVerification: (role: Role) => hasRole(VERIFICATION_ROLES, role),
  fileRequests: (_role: Role) => true,
};
