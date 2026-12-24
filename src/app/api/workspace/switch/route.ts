import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { env } from "@/lib/env";
import { setActiveWorkspace } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const form = await req.formData();
  const companyId = String(form.get("companyId") ?? "");
  const nextRaw = String(form.get("next") ?? "/dashboard");
  const next = safeNext(nextRaw, "/dashboard");
  if (!companyId) {
    return NextResponse.redirect(new URL("/dashboard", env.APP_URL), 303);
  }
  const ok = await setActiveWorkspace(companyId);
  if (!ok) {
    return NextResponse.redirect(new URL(next, env.APP_URL), 303);
  }
  return NextResponse.redirect(new URL(next, env.APP_URL), 303);
}
