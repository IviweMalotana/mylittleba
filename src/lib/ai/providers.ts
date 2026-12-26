/**
 * AI provider abstraction.
 *
 * Agents ask for a completion by role; this module resolves the role to a
 * model and runs it. DeepSeek is the only configured provider for now, so one
 * key powers discovery, BRD, planning, code generation, review and releases.
 *
 * To add another provider later: implement its adapter here and add its key to
 * env.ts. Agents never import a vendor client directly.
 */

import { completeOn, type ActiveProvider } from "./text";
import { withAiUsage } from "./usage";
import { env, features } from "../env";
import type { AgentRole } from "../domain";

export type ProviderName = "deepseek";

export interface AiCompletionRequest {
  system?: string;
  user: string;
  maxTokens?: number;
  // When set, the provider is asked to return a single JSON object matching
  // this (free-form) description. The adapter coerces to JSON.
  jsonShape?: string;
}

export interface AiProvider {
  name: ProviderName;
  ready: boolean;
  completeText(req: AiCompletionRequest, model: string): Promise<string>;
  completeJson<T>(req: AiCompletionRequest, model: string): Promise<T>;
}

function extractJson(text: string): Record<string, unknown> {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("No JSON object found in model response");
  return JSON.parse(candidate.slice(start, end + 1));
}

const deepseek: AiProvider = {
  name: "deepseek",
  ready: features.deepseek,
  async completeText(req) {
    return completeOn("deepseek", {
      system: req.system ?? "",
      user: req.user,
      maxTokens: req.maxTokens,
    });
  },
  async completeJson<T>(req: AiCompletionRequest): Promise<T> {
    const text = await completeOn("deepseek", {
      system: req.system ?? "",
      user: req.user,
      maxTokens: req.maxTokens,
      json: true,
    });
    return extractJson(text) as T;
  },
};

const providers: Record<ProviderName, AiProvider> = { deepseek };

export function getProvider(name: ProviderName): AiProvider {
  return providers[name];
}

export interface Resolved {
  provider: ProviderName;
  model: string;
}

/** The default provider:model when the company sets no routing for a role. */
export function defaultRoute(): Resolved {
  return { provider: "deepseek", model: env.DEEPSEEK_MODEL };
}

/**
 * Resolve a `deepseek:model` string from the company's routing config. A role
 * with no explicit route uses the deployment default. Any other provider name
 * is ignored for now.
 */
export function pickModel(
  role: AgentRole,
  routingJson: string | null | undefined
): Resolved {
  const routing = parseRouting(routingJson);
  const raw = routing[role];
  if (raw && raw.includes(":")) {
    const [provider, ...rest] = raw.split(":");
    const model = rest.join(":");
    if (provider === "deepseek" && model && providers.deepseek.ready) {
      return { provider: "deepseek", model };
    }
  }
  return defaultRoute();
}

function parseRouting(json: string | null | undefined): Partial<Record<AgentRole, string>> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json);
    return typeof parsed === "object" && parsed ? parsed : {};
  } catch {
    return {};
  }
}

/** Agent entry point. Chooses the DeepSeek model for `role` and runs JSON. */
export async function runAgentJson<T>(opts: {
  role: AgentRole;
  routing: string | null | undefined;
  req: AiCompletionRequest;
}): Promise<T> {
  const picked = pickModel(opts.role, opts.routing);
  return withAiUsage({ role: opts.role }, () =>
    getProvider(picked.provider).completeJson<T>(opts.req, picked.model)
  );
}

/** Agent entry point for prose. */
export async function runAgentText(opts: {
  role: AgentRole;
  routing: string | null | undefined;
  req: AiCompletionRequest;
}): Promise<string> {
  const picked = pickModel(opts.role, opts.routing);
  return withAiUsage({ role: opts.role }, () =>
    getProvider(picked.provider).completeText(opts.req, picked.model)
  );
}

export { activeModel, activeProvider, aiReady } from "./text";
export type { ActiveProvider };
