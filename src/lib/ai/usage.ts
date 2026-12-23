import { AsyncLocalStorage } from "node:async_hooks";
import { db } from "../db";
import { env } from "../env";

/**
 * Per-customer AI cost accounting.
 *
 * The model adapter cannot know which workspace a completion belongs to, so the
 * job worker and the server actions that call the model open a usage context
 * around the work. The adapter records the tokens the provider reports and the
 * cost, and the admin back office aggregates it by workspace.
 *
 * Calls made outside a context (diagnostics, scripts) are not billed to a
 * customer and are deliberately not stored.
 */

export interface AiUsageContext {
  companyId?: string | null;
  requestId?: string | null;
  actorId?: string | null;
  /** Job kind or edit action, e.g. "after_approval", "diagram-edit". */
  kind?: string;
  /** Agent role, when the caller knows it. */
  role?: string;
}

const storage = new AsyncLocalStorage<AiUsageContext>();

/** Run `fn` with a usage context, inheriting any outer context. */
export function withAiUsage<T>(ctx: AiUsageContext, fn: () => Promise<T>): Promise<T> {
  const parent = storage.getStore();
  return storage.run({ ...parent, ...ctx }, fn);
}

export function currentAiUsage(): AiUsageContext | undefined {
  return storage.getStore();
}

function price(raw: string, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** Micro-USD per one million tokens. */
export function prices(): { input: number; cached: number; output: number } {
  return {
    input: price(env.DEEPSEEK_PRICE_INPUT, 270_000),
    cached: price(env.DEEPSEEK_PRICE_CACHED_INPUT, 70_000),
    output: price(env.DEEPSEEK_PRICE_OUTPUT, 1_100_000),
  };
}

/**
 * Cost of one completion in micro-USD (1e-6 USD). Rounded to the nearest
 * micro-dollar; a typical call is a few hundred micro-dollars.
 */
export function costMicros(
  promptTokens: number,
  completionTokens: number,
  cachedTokens = 0
): number {
  const p = prices();
  const prompt = Math.max(0, Math.trunc(promptTokens));
  const completion = Math.max(0, Math.trunc(completionTokens));
  const cached = Math.min(Math.max(0, Math.trunc(cachedTokens)), prompt);
  const uncached = prompt - cached;
  return Math.round((uncached * p.input + cached * p.cached + completion * p.output) / 1_000_000);
}

/** Record one provider call against the current workspace, if there is one. */
export async function recordAiUsage(input: {
  model: string;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  customKey?: boolean;
}): Promise<void> {
  const ctx = storage.getStore();
  if (!ctx?.companyId) return;

  const promptTokens = Math.max(0, Math.trunc(input.promptTokens ?? 0));
  const completionTokens = Math.max(0, Math.trunc(input.completionTokens ?? 0));
  const cachedTokens = Math.min(
    Math.max(0, Math.trunc(input.cachedTokens ?? 0)),
    promptTokens
  );
  const totalTokens = promptTokens + completionTokens;
  if (totalTokens === 0) return;

  try {
    await db.aiUsage.create({
      data: {
        companyId: ctx.companyId,
        requestId: ctx.requestId ?? null,
        actorId: ctx.actorId ?? null,
        kind: ctx.kind ?? "agent",
        role: ctx.role ?? null,
        model: input.model,
        promptTokens,
        cachedTokens,
        completionTokens,
        totalTokens,
        costMicros: input.customKey
          ? 0
          : costMicros(promptTokens, completionTokens, cachedTokens),
      },
    });
  } catch (err) {
    // Cost accounting must never break the agent that is running.
    console.warn(`[ai] usage not recorded: ${(err as Error).message}`);
  }
}
