import { db } from "../db";
import { decryptSecret } from "../crypto";
import { env } from "../env";

export type WorkspaceAiProvider = "deepseek" | "openai";

export interface WorkspaceAiRuntimeConfig {
  source: "default" | "custom";
  provider: WorkspaceAiProvider;
  apiKey: string;
  baseUrl: string;
  model: string;
  label: string;
}

export interface WorkspaceAiSettingsView {
  mode: "default" | "custom";
  provider: WorkspaceAiProvider;
  hasKey: boolean;
  baseUrl: string;
  model: string;
  defaultModel: string;
  defaultBaseUrl: string;
}

export function defaultWorkspaceAiSettings(): WorkspaceAiSettingsView {
  return {
    mode: "default",
    provider: "deepseek",
    hasKey: false,
    baseUrl: "",
    model: "",
    defaultModel: env.DEEPSEEK_MODEL,
    defaultBaseUrl: env.DEEPSEEK_BASE_URL,
  };
}

export async function getWorkspaceAiSettings(companyId: string): Promise<WorkspaceAiSettingsView> {
  const company = await db.company
    .findUnique({
      where: { id: companyId },
      select: {
        aiKeyMode: true,
        aiProvider: true,
        aiApiKeyCipher: true,
        aiBaseUrl: true,
        aiModel: true,
      },
    })
    .catch(() => null);
  if (!company) return defaultWorkspaceAiSettings();
  const mode = company.aiKeyMode === "custom" ? "custom" : "default";
  return {
    mode,
    provider: company.aiProvider === "openai" ? "openai" : "deepseek",
    hasKey: Boolean(decryptSecret(company.aiApiKeyCipher)),
    baseUrl: company.aiBaseUrl ?? "",
    model: company.aiModel ?? "",
    defaultModel: env.DEEPSEEK_MODEL,
    defaultBaseUrl: env.DEEPSEEK_BASE_URL,
  };
}

/**
 * Resolve the key/base/model for one workspace. Returns null for custom mode when
 * the stored key/endpoint is incomplete so the caller falls back to default.
 */
export async function resolveWorkspaceAiConfig(
  companyId: string
): Promise<WorkspaceAiRuntimeConfig | null> {
  const company = await db.company
    .findUnique({
      where: { id: companyId },
      select: {
        aiKeyMode: true,
        aiProvider: true,
        aiApiKeyCipher: true,
        aiBaseUrl: true,
        aiModel: true,
      },
    })
    .catch(() => null);
  if (!company || company.aiKeyMode !== "custom") return null;
  const apiKey = decryptSecret(company.aiApiKeyCipher);
  if (!apiKey) return null;
  const provider: WorkspaceAiProvider = company.aiProvider === "openai" ? "openai" : "deepseek";
  const baseUrl = (
    company.aiBaseUrl ||
    (provider === "deepseek" ? env.DEEPSEEK_BASE_URL : "")
  ).trim();
  const model = (
    company.aiModel ||
    (provider === "deepseek" ? env.DEEPSEEK_MODEL : "")
  ).trim();
  if (!baseUrl || !model) return null;
  return {
    source: "custom",
    provider,
    apiKey,
    baseUrl,
    model,
    label: provider === "openai" ? "OpenAI-compatible" : "DeepSeek",
  };
}

export function defaultWorkspaceAiConfig(): WorkspaceAiRuntimeConfig | null {
  if (!env.DEEPSEEK_API_KEY) return null;
  return {
    source: "default",
    provider: "deepseek",
    apiKey: env.DEEPSEEK_API_KEY,
    baseUrl: env.DEEPSEEK_BASE_URL,
    model: env.DEEPSEEK_MODEL,
    label: "DeepSeek",
  };
}
