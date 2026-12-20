import { timingSafeEqual } from "node:crypto";
import { DEFAULT_CLAUDE_ESCALATION_MODEL, FIREWORKS_CHAT_COMPLETIONS_URL } from "./fireworks";
import { classifyModelFamily } from "./pricing";
import { shadowStore, type ShadowArmReceipt } from "./shadow-store";
import { object, parseChatCompletion, parseMessages, parseTools } from "./trace-parser";
import type { CandidateRunResult, JsonObject, TraceRecord } from "./types";
import { clusterFeatures, verifyTrace } from "./verifier";
import { parseStrictJson } from "./verifier/json";

/** An independently documented Fireworks Ultra-fast serverless route, not a base-model ID. */
export const SHADOW_OPEN_MODEL = "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast";
const BODY_LIMIT = 1_000_000;
const CAPTURE_LIMIT = 2_000_000;
const mirrorLimit = 8;
let activeMirrors = 0;

export function shadowAuthorized(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin") {
    const origin = request.headers.get("origin");
    const referer = request.headers.get("referer");
    const parsedUrl = new URL(request.url);
    const expectedOrigins = new Set([parsedUrl.origin]);
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    if (host) expectedOrigins.add(`${request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || parsedUrl.protocol.slice(0, -1)}://${host}`);
    const matches = (value: string | null) => {
      if (!value) return false;
      try { return expectedOrigins.has(new URL(value).origin); } catch { return false; }
    };
    if (request.method === "GET" && !origin) return true;
    if (matches(origin)) return true;
    if (!origin && matches(referer)) return true;
  }
  const configured = process.env.CUTOVER_SHADOW_KEY;
  const provided = request.headers.get("authorization");
  if (!configured || !provided) return false;
  const expected = Buffer.from(`Bearer ${configured}`);
  const actual = Buffer.from(provided);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export const shadowError = (message: string, status: number) =>
  Response.json({ error: { message, type: status < 500 ? "invalid_request_error" : "api_error" } }, { status });

async function captureBounded(body: ReadableStream<Uint8Array>, maximum: number) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, output = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return output + decoder.decode();
      size += value.byteLength;
      if (size > maximum) throw new Error("Capture limit exceeded.");
      output += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function passthrough(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  let finish: (text: string | undefined) => void = () => {};
  const captured = new Promise<string | undefined>(resolve => { finish = resolve; });
  const parts: Uint8Array[] = [];
  let size = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          try {
            const decoder = new TextDecoder("utf-8", { fatal: true });
            finish(size <= CAPTURE_LIMIT ? parts.map(part => decoder.decode(part, { stream: true })).join("") + decoder.decode() : undefined);
          } catch { finish(undefined); }
          return;
        }
        controller.enqueue(value);
        if (size <= CAPTURE_LIMIT) {
          size += value.byteLength;
          if (size <= CAPTURE_LIMIT) parts.push(value.slice()); else parts.length = 0;
        }
      } catch {
        finish(undefined);
        controller.error(new Error("Primary response stream interrupted."));
      }
    },
    cancel() { finish(undefined); return reader.cancel().catch(() => undefined); },
  });
  return { stream, captured };
}

function captureResponse(text: string, model: string, headerModel: string | undefined, streaming: boolean): CandidateRunResult {
  if (!streaming) return parseChatCompletion(parseStrictJson(text, false), model, headerModel);
  let content = "", id: string | undefined, served: string | undefined, finish: string | undefined;
  let done = false;
  const tools = new Map<number, { name: string; arguments: string }>();
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).replace(/^ /, "")).join("\n");
    if (!data.trim()) continue;
    if (data.trim() === "[DONE]") { done = true; break; }
    const chunk = object(parseStrictJson(data, false));
    if (!chunk || chunk.error !== undefined) throw new Error("Incomplete upstream stream.");
    if (typeof chunk.id === "string") id ??= chunk.id;
    if (typeof chunk.model === "string" && chunk.model !== "auto") served ??= chunk.model;
    const choice = Array.isArray(chunk.choices) ? object(chunk.choices[0]) : undefined;
    if (typeof choice?.finish_reason === "string") finish = choice.finish_reason;
    const delta = object(choice?.delta);
    if (typeof delta?.content === "string") content += delta.content;
    if (Array.isArray(delta?.tool_calls)) for (const entry of delta.tool_calls) {
      const tool = object(entry);
      const fn = object(tool?.function);
      const i = tool?.index;
      if (typeof i !== "number" || !Number.isSafeInteger(i) || i < 0) throw new Error("Invalid tool delta.");
      const previous = tools.get(i) ?? { name: "", arguments: "" };
      previous.name += typeof fn?.name === "string" ? fn.name : "";
      previous.arguments += typeof fn?.arguments === "string" ? fn.arguments : "";
      tools.set(i, previous);
    }
  }
  if (!done || !finish) throw new Error("Incomplete upstream stream.");
  return parseChatCompletion({ id, model: served, choices: [{ finish_reason: finish,
    message: { content, tool_calls: [...tools].sort(([a], [b]) => a - b).map(([, fn]) => ({ function: fn })) } }] }, model, headerModel);
}

// Only provider model IDs are exposed in the receipt. Free-form response fields
// (including diff paths, output, and provider errors) are deliberately excluded.
function modelLabel(model: string | undefined) {
  if (!model || model === "auto" || !/^[a-zA-Z0-9./_-]{1,150}$/.test(model)) return undefined;
  if (/^(?:fw_|sk-ant-)/i.test(model) ||
      [process.env.FIREWORKS_API_KEY, process.env.ANTHROPIC_API_KEY, process.env.CUTOVER_SHADOW_KEY].some(key => key && model.includes(key))) return undefined;
  return model;
}

export async function proxyChatCompletion(
  request: Request,
  schedule: (job: () => Promise<void>) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (!shadowAuthorized(request)) return shadowError("Unauthorized.", 401);
  const key = process.env.FIREWORKS_API_KEY;
  const anthropic = process.env.ANTHROPIC_API_KEY;
  const baselineModel = process.env.CUTOVER_SHADOW_CLAUDE_MODEL?.trim() || DEFAULT_CLAUDE_ESCALATION_MODEL;
  if (!key || !/^claude-[a-z0-9-]+$/.test(baselineModel)) return shadowError("Proxy is not configured.", 503);
  let payload: Record<string, unknown> | undefined;
  try { payload = request.body ? object(parseStrictJson(await captureBounded(request.body, BODY_LIMIT), false)) : undefined; }
  catch { return shadowError("Invalid or oversized chat request.", 400); }
  if (!payload || !Array.isArray(payload.messages) || !payload.messages.length) return shadowError("Expected chat messages.", 400);
  const input = payload;
  const streaming = input.stream === true;
  const call = (model: string, signal: AbortSignal, claudeKey: boolean) => fetchImpl(FIREWORKS_CHAT_COMPLETIONS_URL, {
    method: "POST", redirect: "error", signal,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json",
      ...(claudeKey && anthropic ? { "x-anthropic-api-key": anthropic } : {}) },
    body: JSON.stringify({ ...input, model }),
  });
  let response: Response;
  try { response = await call(baselineModel, AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]), true); }
  catch { return shadowError("Primary provider unavailable.", 502); }
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    return shadowError("Primary provider rejected the request.", response.ok ? 502 : response.status);
  }
  const servedHeader = modelLabel(response.headers.get("x-firerouter-served-model") ?? undefined);
  const headers = new Headers({ "Content-Type": response.headers.get("content-type") ?? (streaming ? "text/event-stream" : "application/json"),
    "Cache-Control": "no-store", ...(servedHeader ? { "x-firerouter-served-model": servedHeader } : {}) });
  if (activeMirrors >= mirrorLimit) return new Response(response.body, { status: response.status, headers });
  const { stream, captured } = passthrough(response.body);
  activeMirrors++;
  const shadowId = crypto.randomUUID();
  headers.set("x-cutover-shadow-id", shadowId);
  schedule(async () => {
    const receivedAt = new Date().toISOString();
    let baseline: CandidateRunResult | undefined;
    const unavailable = (stage: "fast" | "auto"): ShadowArmReceipt => ({ stage, status: "UNAVAILABLE", codes: [] });
    let arms: ShadowArmReceipt[] = [unavailable("fast"), unavailable("auto")];
    try {
      const text = await captured;
      if (text === undefined) return;
      try { baseline = captureResponse(text, baselineModel, servedHeader, streaming); } catch { /* No verifiable baseline. */ }
      let trace: TraceRecord | undefined;
      try {
        if (!baseline || classifyModelFamily(baseline.servedModel ?? "") !== "closed_claude" || (input.n !== undefined && input.n !== 1)) {
          throw new Error("No single observed Claude baseline.");
        }
        const format = object(input.response_format);
        const schema = object(object(format?.json_schema)?.schema ?? format?.schema) as JsonObject | undefined;
        const messages = parseMessages(input.messages);
        const tools = parseTools(input.tools);
        // Require an explicit deterministic task opt-in. A schema or matching
        // tool names cannot establish that a creative request is verifiable.
        const optedIn = request.headers.get("x-cutover-verifiable") === "true";
        const toolOnly = !!tools?.length && !!baseline.toolCalls.length && !baseline.output.trim();
        trace = { id: "shadow", mode: "nexus_auto", taskType: "shadow-chat",
          verifiable: optedIn && (toolOnly || !!schema), baseline, messages, tools,
          contract: toolOnly ? { outputFormat: "tool_calls" } : schema ? { outputFormat: "json", schema } : undefined };
      } catch { /* Unsupported input shapes are mirrored without certification. */ }
      arms = await Promise.all(([
        ["fast", SHADOW_OPEN_MODEL], ["auto", "auto"],
      ] as const).map(async ([stage, model]): Promise<ShadowArmReceipt> => {
        try {
          const mirror = await call(model, AbortSignal.timeout(30_000), model === "auto");
          if (!mirror.ok || !mirror.body) {
            void mirror.body?.cancel().catch(() => undefined);
            return unavailable(stage);
          }
          const output = await captureBounded(mirror.body, CAPTURE_LIMIT);
          const observed = captureResponse(output, model, modelLabel(mirror.headers.get("x-firerouter-served-model") ?? undefined), streaming);
          const servedModel = modelLabel(observed.servedModel);
          if (!trace) return { stage, servedModel, status: baseline ? "UNVERIFIABLE_SUBJECTIVE" : "UNAVAILABLE", codes: [] };
          const verdict = verifyTrace(trace, observed);
          return { stage, servedModel, status: verdict.status, codes: [...new Set(verdict.diffs.map(diff => diff.code))],
            features: clusterFeatures(trace, verdict) };
        } catch { return unavailable(stage); }
      }));
    } catch { /* Background capture failures must not affect the primary. */ }
    finally {
      activeMirrors--;
      shadowStore.push({ requestId: shadowId, receivedAt, executionMode: "LIVE", baselineServedModel: modelLabel(baseline?.servedModel), arms });
    }
  });
  return new Response(stream, { status: response.status, headers });
}
