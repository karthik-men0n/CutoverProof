/** Source embedded in the export. No npm dependencies and no embedded credentials. */
export const MIDDLEWARE_SOURCE = String.raw`
type MapValue = Record<string, unknown>;
export type ChatRequest = MapValue & { messages: readonly unknown[]; model?: string; stream?: boolean };
type Reference = {
  output: string; format: string; eligible: boolean; maxLatencyMs?: number;
  tools: readonly { name: string; arguments: string }[];
};
const asObject = (value: unknown): MapValue | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as MapValue : undefined;
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, child) => {
    const record = asObject(child);
    return record ? Object.fromEntries(Object.keys(record).sort().map(k => [k, record[k]])) : child;
  });
}
async function hash(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}
function compactJson(raw: string, allowFence = true): string {
  const source = allowFence ? raw.trim().replace(/^\x60\x60\x60(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n\x60\x60\x60$/i, "$1") : raw;
  JSON.parse(source);
  // Preserve string contents, key order and number lexemes. In particular,
  // duplicate keys do not collapse to the known-good baseline.
  return source.replace(/"(?:\\[\s\S]|[^"\\])*"|[ \t\r\n]+/g, part => part[0] === '"' ? part : "");
}
export function acceptsReplay(reference: Reference, response: unknown, latencyMs?: number): boolean {
  if (!reference.eligible || (reference.maxLatencyMs !== undefined &&
      (!Number.isFinite(latencyMs) || latencyMs! < 0 || latencyMs! > reference.maxLatencyMs))) return false;
  const root = asObject(response);
  const choice = Array.isArray(root?.choices) && root.choices.length === 1 ? asObject(root.choices[0]) : undefined;
  if (!choice || !["stop", "tool_calls", "tool_use", "end_turn", "stop_sequence"].includes(String(choice.finish_reason))) return false;
  const message = asObject(choice.message);
  if (!message) return false;
  const calls = message.tool_calls ?? [];
  if (!Array.isArray(calls) || calls.length !== reference.tools.length) return false;
  if (calls.length && !["tool_calls", "tool_use"].includes(String(choice.finish_reason))) return false;
  const output = typeof message.content === "string" ? message.content : message.content === null && calls.length ? "" : undefined;
  if (output === undefined) return false;
  try {
    if (reference.format === "json" ? compactJson(output) !== compactJson(reference.output) :
        reference.format === "tool_calls" ? output.trim() !== "" : output !== reference.output) return false;
    return calls.every((raw, i) => {
      const call = asObject(raw);
      const fn = asObject(call?.function);
      return call?.type === "function" && fn?.name === reference.tools[i].name &&
        typeof fn.arguments === "string" && compactJson(fn.arguments, false) === compactJson(reference.tools[i].arguments, false);
    });
  } catch {
    return false;
  }
}
export interface CutoverOptions {
  fireworksApiKey: string;
  anthropicApiKey?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}
const modelId = (value: string) => value.replace(/^accounts\/fireworks\/models\//, "");
/** Returns the raw OpenAI-compatible Response. Streaming is conservatively pinned. */
export async function routeChat(request: ChatRequest, options: CutoverOptions): Promise<Response> {
  if (!options.fireworksApiKey?.trim()) throw new Error("Fireworks API key is required.");
  const { model: _callerModel, ...payload } = request;
  const call = (model: string, withClaudeKey: boolean) =>
    (options.fetch ?? globalThis.fetch)("https://api.fireworks.ai/inference/v1/chat/completions", {
      method: "POST", redirect: "error", signal: options.signal,
      headers: {
        Authorization: "Bearer " + options.fireworksApiKey,
        "Content-Type": "application/json",
        ...(withClaudeKey && options.anthropicApiKey ? { "x-anthropic-api-key": options.anthropicApiKey } : {}),
      },
      body: JSON.stringify({ ...payload, model }),
    });
  if (request.stream !== true) {
    const { stream: _stream, ...evidence } = payload;
    const key = await hash(canonical(evidence));
    const rule = policy.rules.find(entry => entry.requestHashes.includes(key));
    const reference = references[key];
    if (rule && reference?.eligible && (rule.action === "ROUTE_FAST_OPEN" || rule.action === "ESCALATE_CLAUDE")) {
      const start = performance.now();
      const candidate = await call(rule.model, rule.action === "ESCALATE_CLAUDE" || rule.model === "auto").catch(() => undefined);
      if (candidate?.ok) {
        try {
          const payload: unknown = await candidate.clone().json();
          const served = candidate.headers.get("x-firerouter-served-model") ?? asObject(payload)?.model;
          if (typeof served === "string" && reference.servedModel &&
              modelId(served) === modelId(reference.servedModel) &&
              acceptsReplay(reference, payload, performance.now() - start)) return candidate;
        } catch { /* Fall back without exposing the provider error body. */ }
      }
      void candidate?.body?.cancel().catch(() => undefined);
    }
  }
  return call(policy.baselineModel, true);
}
`;
