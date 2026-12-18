import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { destroySession } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Stable sign-out endpoint so open tabs work across deployments. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  await destroySession();
  return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  await destroySession();
  return NextResponse.redirect(new URL("/login", env.APP_URL), 303);
}
