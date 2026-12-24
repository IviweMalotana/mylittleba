import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser, can } from "@/lib/auth";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { getWorkspaceAiSettings } from "@/lib/ai/workspace-ai";
import { isPublicHttpUrl } from "@/lib/net/safe-url";

export const dynamic = "force-dynamic";

async function validBaseUrl(value: string): Promise<boolean> {
  if (!value) return true;
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return await isPublicHttpUrl(url.toString());
    if (url.protocol === "http:") {
      // Localhost HTTP is only tolerated outside production. In production the
      // server-side AI call must target a public https endpoint (no SSRF to
      // cloud metadata, loopback or Railway private networking).
      if (process.env.NODE_ENV === "production") return false;
      return /^(localhost|127\.0\.0\.1)$/i.test(url.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

/** Save per-workspace AI key preference: platform default or bring-your-own. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Please sign in again." }, { status: 401 });
  }
  if (!can.manageCompany(user.role)) {
    return NextResponse.json(
      { ok: false, error: "Only workspace owners and administrators can change the AI key." },
      { status: 403 }
    );
  }
  const form = await req.formData();
  const mode = String(form.get("aiKeyMode") ?? "default") === "custom" ? "custom" : "default";
  const provider = String(form.get("aiProvider") ?? "deepseek") === "openai" ? "openai" : "deepseek";
  const rawKey = String(form.get("aiApiKey") ?? "").trim();
  const rawBaseUrl = String(form.get("aiBaseUrl") ?? "").trim().replace(/\/+$/, "");
  const model = String(form.get("aiModel") ?? "").trim().slice(0, 120);

  const company = await db.company.findUnique({
    where: { id: user.companyId },
    select: { aiApiKeyCipher: true },
  });
  const existingKey = decryptSecret(company?.aiApiKeyCipher ?? null);

  if (mode === "custom") {
    const key = rawKey || existingKey;
    if (!key) {
      return NextResponse.json(
        { ok: false, error: "Paste your API key or switch back to the default key." },
        { status: 400 }
      );
    }
    if (!(await validBaseUrl(rawBaseUrl))) {
      return NextResponse.json(
        { ok: false, error: "Enter a public https:// base URL (localhost is only allowed in development)." },
        { status: 400 }
      );
    }
    if (provider === "openai" && (!rawBaseUrl || !model)) {
      return NextResponse.json(
        { ok: false, error: "OpenAI-compatible providers need both a base URL and a model." },
        { status: 400 }
      );
    }
    await db.company.update({
      where: { id: user.companyId },
      data: {
        aiKeyMode: "custom",
        aiProvider: provider,
        aiApiKeyCipher: rawKey ? encryptSecret(rawKey) : company?.aiApiKeyCipher ?? null,
        aiBaseUrl: rawBaseUrl || null,
        aiModel: model || null,
      },
    });
  } else {
    await db.company.update({
      where: { id: user.companyId },
      data: {
        aiKeyMode: "default",
        aiProvider: "deepseek",
        aiBaseUrl: null,
        aiModel: null,
      },
    });
  }

  revalidatePath("/dashboard");
  revalidatePath("/design");
  revalidatePath("/settings");
  const settings = await getWorkspaceAiSettings(user.companyId);
  return NextResponse.json({ ok: true, settings });
}
