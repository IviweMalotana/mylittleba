import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { revalidatePath } from "next/cache";
import { env } from "@/lib/env";
import { getCurrentUser, can } from "@/lib/auth";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
  if (!can.manageCompany(user.role)) {
    return NextResponse.redirect(new URL("/dashboard", env.APP_URL), 303);
  }
  const form = await req.formData();
  const name = String(form.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (name) {
    await db.company.update({
      where: { id: user.companyId },
      data: { name },
    });
  }
  revalidatePath("/dashboard");
  revalidatePath("/", "layout");
  const nextRaw = String(form.get("next") ?? "/dashboard");
  const next = safeNext(nextRaw, "/dashboard");
  return NextResponse.redirect(new URL(next, env.APP_URL), 303);
}
