import https from "https";
import { env, features } from "../env";
import { currentAiUsage, recordAiUsage } from "./usage";
import { defaultWorkspaceAiConfig, resolveWorkspaceAiConfig } from "./workspace-ai";
import { assertPublicHttpUrl } from "../net/safe-url";

/**
 * The single text-generation choke point for MyLittleBA.
 *
 * Every agent — including the builder, planner and code reviewer — comes
 * through here. DeepSeek is the only configured provider for now: it holds the
 * long BA conversation and writes the code changes.
 *
 * Everything here goes over raw node:https. Next.js patches global fetch, and
 * the patched keep-alive pool produced ERR_STREAM_PREMATURE_CLOSE on the
 * production host. A fresh TLS connection per request avoids that layer.
 */

const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 120_000;

export type ActiveProvider = "deepseek" | "none";

export function activeProvider(): ActiveProvider {
  return features.deepseek ? "deepseek" : "none";
}

/** Truthy when the DeepSeek provider is configured. */
export function aiReady(): boolean {
  return activeProvider() !== "none";
}

/** The model id currently answering, for the UI and audit fields. */
export function activeModel(): string {
  return features.deepseek ? env.DEEPSEEK_MODEL : "fallback";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Token budgets to try for one completion. DeepSeek can spend the whole budget
 * on hidden reasoning and return an empty answer with `finish_reason: length`;
 * a larger budget usually gets the actual answer out. Exported for tests.
 */
export function tokenBudgets(initial: number, max = 16000): number[] {
  const first = Math.max(1, Math.floor(initial));
  const budgets = [first];
  for (const factor of [2, 3]) {
    const next = Math.min(first * factor, max);
    if (next > budgets[budgets.length - 1]) budgets.push(next);
  }
  return budgets;
}

function postJson(
  baseUrl: string,
  path: string,
  headers: Record<string, string>,
  payload: string
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      reject(new Error(`Invalid AI base URL: ${baseUrl}`));
      return;
    }
    if (url.protocol !== "https:") {
      reject(new Error("AI base URL must use https://"));
      return;
    }
    const basePath = url.pathname.replace(/\/+$/, "");
    const fullPath = `${basePath}${path.startsWith("/") ? path : `/${path}`}`;
    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port ? Number(url.port) : 443,
        path: fullPath,
        method: "POST",
        agent: false,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
          ...headers,
        },
        timeout: REQUEST_TIMEOUT_MS,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("AI request timed out")));
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function isRetryable(status: number, message: string): boolean {
  if (status === 429 || status >= 500) return true;
  const m = message.toLowerCase();
  return (
    m.includes("premature close") ||
    m.includes("socket hang up") ||
    m.includes("timed out") ||
    m.includes("econnreset") ||
    m.includes("epipe")
  );
}

async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await run();
    } catch (err) {
      lastErr = err;
      if (attempt === MAX_ATTEMPTS) break;
      const message = String((err as Error)?.message ?? err);
      if (!isRetryable(0, message)) break;
      await sleep(500 * attempt);
    }
  }
  throw lastErr;
}

async function deepSeekText(args: {
  system: string;
  user: string;
  maxTokens?: number;
  json?: boolean;
}): Promise<string> {
  const ctx = currentAiUsage();
  const workspaceConfig = ctx?.companyId
    ? await resolveWorkspaceAiConfig(ctx.companyId)
    : null;
  const config = workspaceConfig ?? defaultWorkspaceAiConfig();
  if (!config) {
    throw new Error(
      "No AI provider configured. Add your own API key in workspace info or set DEEPSEEK_API_KEY on the server."
    );
  }
  // Re-check at call time too: a workspace could have stored a private endpoint
  // before validation was added, or DNS could later point somewhere internal.
  if (process.env.NODE_ENV === "production") {
    try {
      await assertPublicHttpUrl(config.baseUrl);
    } catch {
      throw new Error("AI base URL must be a public https:// endpoint.");
    }
  }

  let lastFinish = "unknown";
  let bestText = "";
  let jsonMode = Boolean(args.json);
  for (const maxTokens of tokenBudgets(args.maxTokens ?? 2000)) {
    const buildPayload = (withJsonMode: boolean) =>
      JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: maxTokens,
        stream: false,
        ...(withJsonMode ? { response_format: { type: "json_object" } } : {}),
        messages: [
          { role: "system", content: args.system },
          { role: "user", content: args.user },
        ],
      });
    let payload = buildPayload(jsonMode);

    let choice: { message?: { content?: string }; finish_reason?: string };
    try {
      choice = await withRetry(async () => {
        const res = await postJson(
          config.baseUrl,
          "/chat/completions",
          { authorization: `Bearer ${config.apiKey}` },
          payload
        );
        if (res.status !== 200) {
          const err = new Error(`${config.label} ${res.status}: ${res.body.slice(0, 300)}`);
          (err as { retryable?: boolean }).retryable = isRetryable(res.status, res.body);
          throw err;
        }
        const data = JSON.parse(res.body) as {
          choices?: { message?: { content?: string }; finish_reason?: string }[];
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            total_tokens?: number;
            prompt_cache_hit_tokens?: number;
          };
        };
        if (data.usage) {
          await recordAiUsage({
            model: config.model,
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            cachedTokens: data.usage.prompt_cache_hit_tokens,
            customKey: config.source === "custom",
          });
        }
        return data.choices?.[0] ?? {};
      });
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      // Some models/endpoints do not support response_format. Fall back once to
      // prompt-only JSON instead of failing the whole call.
      if (jsonMode && message.includes("response_format")) {
        jsonMode = false;
        payload = buildPayload(false);
        try {
          const res = await postJson(
            config.baseUrl,
            "/chat/completions",
            { authorization: `Bearer ${config.apiKey}` },
            payload
          );
          if (res.status === 200) {
            const data = JSON.parse(res.body) as {
              choices?: { message?: { content?: string }; finish_reason?: string }[];
              usage?: {
                prompt_tokens?: number;
                completion_tokens?: number;
                total_tokens?: number;
                prompt_cache_hit_tokens?: number;
              };
            };
            if (data.usage) {
              await recordAiUsage({
                model: config.model,
                promptTokens: data.usage.prompt_tokens,
                completionTokens: data.usage.completion_tokens,
                cachedTokens: data.usage.prompt_cache_hit_tokens,
                customKey: config.source === "custom",
              });
            }
            const choice = data.choices?.[0] ?? {};
            const text = (choice.message?.content ?? "").trim();
            lastFinish = choice.finish_reason ?? "unknown";
            if (text && lastFinish !== "length") return text;
            if (text && !bestText) bestText = text;
            if (lastFinish !== "length") break;
            continue;
          }
        } catch {
          // Fall through and report the original error below.
        }
      }
      // A model that rejects the larger budget is not worth retrying: stop the
      // ladder and report the truncation that caused it.
      if (lastFinish === "length") break;
      throw error;
    }

    const text = (choice.message?.content ?? "").trim();
    lastFinish = choice.finish_reason ?? "unknown";
    // Content cut off by the token budget is not usable: retry with more room.
    // Keep it only as a last resort when every budget is exhausted.
    if (text && lastFinish !== "length") return text;
    if (text && !bestText) bestText = text;
    // Only a length-truncated answer is worth retrying with more room.
    if (lastFinish !== "length") break;
  }

  if (bestText) return bestText;
  throw new Error(`${config.label} returned an empty answer (finish: ${lastFinish}).`);
}

/** Run a completion on DeepSeek. Kept for the provider adapter's call shape. */
export async function completeOn(
  _provider: "deepseek",
  args: { system: string; user: string; maxTokens?: number; json?: boolean }
): Promise<string> {
  return deepSeekText(args);
}

/** Full text of one completion. */
export async function completeText(args: {
  system: string;
  user: string;
  maxTokens?: number;
  json?: boolean;
}): Promise<string> {
  return deepSeekText(args);
}

/**
 * Ask for one JSON object. The prompt tells the model to reply with JSON only;
 * we still extract the first {...} block defensively.
 */
export async function completeJson(
  args: { system: string; user: string; maxTokens?: number; json?: boolean }
): Promise<Record<string, unknown>> {
  let budget = args.maxTokens ?? 2000;
  let lastError: unknown = null;
  // A long structured answer can be cut off mid-object even when the provider
  // returns content. Retry with a larger budget and an explicit instruction to
  // keep the JSON compact, so the generator can still fall back to its
  // deterministic template if every attempt fails.
  for (let attempt = 0; attempt < 2; attempt++) {
    const user =
      attempt === 0
        ? args.user
        : `${args.user}\n\nIMPORTANT: your previous reply was cut off or was not valid JSON. Reply again with one COMPLETE, valid, compact JSON object matching the exact shape. Keep every string under 25 words, no markdown fences, no commentary.`;
    const text = await completeText({ ...args, user, maxTokens: budget, json: true });
    try {
      return extractJson(text);
    } catch (err) {
      lastError = err;
      if (attempt === 1) {
        console.warn(
          `[ai] JSON parse failed after retry: ${(err as Error).message} | tail: ${text.slice(-160).replace(/\s+/g, " ")}`
        );
      }
      budget = Math.min(Math.max(budget * 3, 6000), 16000);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Model did not return valid JSON");
}

function extractJson(text: string): Record<string, unknown> {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1) {
    throw new Error("No JSON object found in model response");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}
