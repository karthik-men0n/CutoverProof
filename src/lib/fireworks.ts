import {
  calculateClaudeBaselineCost,
  calculateRunCost,
  classifyModelFamily,
  DEFAULT_CLAUDE_BASELINE_MODEL,
  type ModelFamily,
  type RunCost,
} from "./pricing";
import type {
  CandidateRunResult,
  ComparisonMode,
  ExecutionMode,
  FunctionToolDefinition,
  JsonObject,
  Measured,
  NumericInvariant,
  RunMetrics,
  ToolCall,
  TraceMessage,
  TraceRecord,
  VerificationVerdict,
} from "./types";
import { verifyTrace } from "./verifier";

/** Server-only module. API keys are read from the environment and never returned. */

export const FIREWORKS_CHAT_COMPLETIONS_URL = "https://api.fireworks.ai/inference/v1/chat/completions";
export const NEXUS_AUTO_MODEL = "auto" as const;
export const OPEN_REPLAY_MODELS = [
  "accounts/fireworks/models/deepseek-v4p1-flash-1214",
  "accounts/fireworks/models/glm-5p3-flash",
] as const;
export type OpenReplayModel = (typeof OPEN_REPLAY_MODELS)[number];
export const DEFAULT_OPEN_REPLAY_MODEL: OpenReplayModel = OPEN_REPLAY_MODELS[0];
/** Nexus docs currently list claude-opus-5-5, claude-sonnet-5-5, and Fable IDs as direct Claude models. */
export const DEFAULT_CLAUDE_ESCALATION_MODEL = "claude-opus-5-5";
export const DEFAULT_CONCURRENCY = 16;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_RETRY_BASE_DELAY_MS = 250;

export interface InferenceEnvironment {
  readonly FIREWORKS_API_KEY?: string;
  readonly ANTHROPIC_API_KEY?: string;
}

export interface InferenceDependencies {
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly env?: InferenceEnvironment;
}

export type InferenceErrorCode =
  | "CONFIG_ERROR"
  | "HTTP_ERROR"
  | "TIMEOUT"
  | "TRANSPORT_ERROR"
  | "INVALID_STREAM";

export class InferenceError extends Error {
  readonly code: InferenceErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(code: InferenceErrorCode, message: string, options: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = "InferenceError";
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

export interface SerializedInferenceError {
  readonly code: InferenceErrorCode;
  readonly message: string;
  readonly status?: number;
  readonly retryable: boolean;
}

function serializeError(error: unknown): SerializedInferenceError {
  if (error instanceof InferenceError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.status === undefined ? {} : { status: error.status }),
      retryable: error.retryable,
    };
  }
  return { code: "TRANSPORT_ERROR", message: "Inference failed before a response was received.", retryable: false };
}

export interface InferenceCall {
  readonly model: string;
  readonly messages: readonly TraceMessage[];
  readonly tools?: readonly FunctionToolDefinition[];
  /** Applied as a Fireworks response_format only for object-valued JSON Schemas. */
  readonly schema?: JsonObject | boolean;
  readonly maxTokens?: number;
}

export interface StreamDeltaEvent {
  readonly content?: string;
  readonly toolCallDelta?: boolean;
}

export interface RetryEvent {
  readonly attempt: number;
  readonly delayMs: number;
  readonly status?: number;
}

export interface InferenceRuntimeOptions extends InferenceDependencies {
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly claudeBaselineModel?: string;
  readonly onDelta?: (delta: StreamDeltaEvent) => void;
  readonly onRetry?: (retry: RetryEvent) => void;
}

export interface InferenceResult extends CandidateRunResult {
  readonly executionMode: ExecutionMode;
  /** Classified from the actual served model only. */
  readonly modelFamily: ModelFamily;
  readonly attempts: number;
  readonly servedModelSource?: "header" | "chunk";
  /** Reference-price estimate from measured token counts, never an invoice. */
  readonly estimatedCost?: RunCost;
  /** Same measured tokens priced on the configured Claude comparison baseline. */
  readonly claudeBaselineEstimate?: RunCost;
}

function finiteNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function measured(value: number): Measured<number> {
  return { provenance: "MEASURED", value };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isJsonObject(value: JsonObject | boolean | undefined): value is JsonObject {
  return value !== undefined && typeof value === "object" && value !== null && !Array.isArray(value);
}

function providerForFamily(family: ModelFamily): CandidateRunResult["provider"] {
  if (family === "closed_claude") return "anthropic";
  if (family === "open_weight") return "fireworks";
  return "other";
}

function readEnv(env?: InferenceEnvironment): InferenceEnvironment {
  return env ?? {
    FIREWORKS_API_KEY: process.env.FIREWORKS_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  };
}

function runtimeDefaults(runtime: InferenceRuntimeOptions) {
  const timeoutMs = runtime.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = runtime.maxRetries ?? DEFAULT_MAX_RETRIES;
  const retryBaseDelayMs = runtime.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  if (!finiteNonNegative(timeoutMs) || timeoutMs === 0) throw new InferenceError("CONFIG_ERROR", "timeoutMs must be positive.");
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) throw new InferenceError("CONFIG_ERROR", "maxRetries must be a non-negative integer.");
  if (!finiteNonNegative(retryBaseDelayMs)) throw new InferenceError("CONFIG_ERROR", "retryBaseDelayMs must be non-negative.");
  return {
    timeoutMs,
    maxRetries,
    retryBaseDelayMs,
    claudeBaselineModel: runtime.claudeBaselineModel?.trim() || DEFAULT_CLAUDE_BASELINE_MODEL,
    now: runtime.now ?? (() => performance.now()),
    sleep: runtime.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    fetchImpl: runtime.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init)),
    env: readEnv(runtime.env),
  };
}

function buildRequestBody(call: InferenceCall): Record<string, unknown> {
  if (!call.model.trim()) throw new InferenceError("CONFIG_ERROR", "An explicit request model is required.");
  if (!call.messages.length) throw new InferenceError("CONFIG_ERROR", "At least one message is required.");
  if (call.maxTokens !== undefined && (!Number.isSafeInteger(call.maxTokens) || call.maxTokens <= 0)) {
    throw new InferenceError("CONFIG_ERROR", "maxTokens must be a positive integer.");
  }
  const body: Record<string, unknown> = {
    model: call.model,
    messages: call.messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (call.tools?.length) body.tools = call.tools;
  if (isJsonObject(call.schema)) {
    body.response_format = {
      type: "json_schema",
      json_schema: { name: "cutoverproof_response", schema: call.schema },
    };
  }
  if (call.maxTokens !== undefined) body.max_tokens = call.maxTokens;
  return body;
}

function buildHeaders(model: string, env: InferenceEnvironment): Record<string, string> {
  const fireworksKey = env.FIREWORKS_API_KEY?.trim();
  if (!fireworksKey) throw new InferenceError("CONFIG_ERROR", "FIREWORKS_API_KEY is not configured.");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${fireworksKey}`,
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim();
  // Auto may route to Claude. Direct Claude IDs need the provider credential.
  // Direct open-weight requests deliberately do not receive the Anthropic key.
  if (anthropicKey && (model === NEXUS_AUTO_MODEL || classifyModelFamily(model) === "closed_claude")) {
    headers["x-anthropic-api-key"] = anthropicKey;
  }
  return headers;
}

interface ToolAccumulator {
  id?: string;
  name: string;
  arguments: string;
}

interface StreamOutcome {
  readonly responseId?: string;
  readonly servedModel?: string;
  readonly servedModelSource?: "header" | "chunk";
  readonly output: string;
  readonly finishReason: string | null;
  readonly toolCalls: readonly ToolCall[];
  readonly metrics: RunMetrics;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly cachedTokens?: number;
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function addUsageFromChunk(chunk: Record<string, unknown>, outcome: {
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
}) {
  if (!isRecord(chunk.usage)) return;
  const usage = chunk.usage;
  const prompt = nonNegativeInteger(usage.prompt_tokens);
  const completion = nonNegativeInteger(usage.completion_tokens);
  if (prompt !== undefined) outcome.promptTokens = prompt;
  if (completion !== undefined) outcome.completionTokens = completion;
  const details = usage.prompt_tokens_details;
  const cached = isRecord(details) ? nonNegativeInteger(details.cached_tokens) : undefined;
  if (cached !== undefined && (outcome.promptTokens === undefined || cached <= outcome.promptTokens)) {
    outcome.cachedTokens = cached;
  }
}

async function streamAttempt(
  call: InferenceCall,
  body: string,
  headers: Record<string, string>,
  runtime: ReturnType<typeof runtimeDefaults>,
  onDelta?: (delta: StreamDeltaEvent) => void,
): Promise<StreamOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, runtime.timeoutMs);
  const startedAt = runtime.now();
  let firstDeltaAt: number | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let completed = false;

  try {
    const response = await runtime.fetchImpl(FIREWORKS_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new InferenceError("HTTP_ERROR", `Fireworks request failed with HTTP ${response.status}.`, {
        status: response.status,
        retryable: response.status === 429 || response.status === 503,
      });
    }
    if (!response.body) throw new InferenceError("INVALID_STREAM", "Fireworks returned an empty response stream.");

    const headerModel = response.headers.get("x-firerouter-served-model")?.trim() || undefined;
    let chunkModel: string | undefined;
    let responseId: string | undefined;
    let output = "";
    let finishReason: string | null = null;
    let done = false;
    const toolParts = new Map<number, ToolAccumulator>();
    const usage = {} as { promptTokens?: number; completionTokens?: number; cachedTokens?: number };
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let eventData: string[] = [];

    const accumulateTool = (raw: unknown, fallbackIndex: number): boolean => {
      if (!isRecord(raw)) return false;
      const index = nonNegativeInteger(raw.index) ?? fallbackIndex;
      const fn = isRecord(raw.function) ? raw.function : undefined;
      const id = typeof raw.id === "string" && raw.id ? raw.id : undefined;
      const name = typeof fn?.name === "string" ? fn.name : "";
      const args = typeof fn?.arguments === "string" ? fn.arguments : "";
      if (!id && !name && !args) return false;
      const existing = toolParts.get(index) ?? { name: "", arguments: "" };
      if (id && !existing.id) existing.id = id;
      existing.name += name;
      existing.arguments += args;
      toolParts.set(index, existing);
      return true;
    };

    const handleChunk = (chunk: Record<string, unknown>) => {
      if (chunk.error !== undefined) throw new InferenceError("INVALID_STREAM", "Fireworks emitted an error event in the stream.");
      if (!responseId && typeof chunk.id === "string" && chunk.id.trim()) responseId = chunk.id.trim();
      if (!chunkModel && typeof chunk.model === "string" && chunk.model.trim()) chunkModel = chunk.model.trim();
      addUsageFromChunk(chunk, usage);
      const choice = Array.isArray(chunk.choices) && isRecord(chunk.choices[0]) ? chunk.choices[0] : undefined;
      if (!choice) return;
      if (typeof choice.finish_reason === "string" && choice.finish_reason) finishReason = choice.finish_reason;
      if (!isRecord(choice.delta)) return;
      const delta = choice.delta;
      let meaningful = false;
      let contentDelta: string | undefined;
      let toolDelta = false;
      if (typeof delta.content === "string" && delta.content.length > 0) {
        output += delta.content;
        contentDelta = delta.content;
        meaningful = true;
      }
      if (Array.isArray(delta.tool_calls)) {
        delta.tool_calls.forEach((raw, index) => {
          if (accumulateTool(raw, index)) {
            meaningful = true;
            toolDelta = true;
          }
        });
      }
      if (isRecord(delta.function_call)) {
        const fn = delta.function_call;
        if (accumulateTool({ index: 0, function: fn }, 0)) {
          meaningful = true;
          toolDelta = true;
        }
      }
      if (meaningful) {
        if (firstDeltaAt === undefined) firstDeltaAt = runtime.now();
        onDelta?.({ ...(contentDelta === undefined ? {} : { content: contentDelta }), ...(toolDelta ? { toolCallDelta: true } : {}) });
      }
    };

    const dispatchEvent = () => {
      if (!eventData.length) return;
      const payload = eventData.join("\n");
      eventData = [];
      if (payload.trim() === "[DONE]") {
        done = true;
        return;
      }
      if (!payload.trim()) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch {
        throw new InferenceError("INVALID_STREAM", "Fireworks emitted an invalid stream event.");
      }
      if (!isRecord(parsed)) throw new InferenceError("INVALID_STREAM", "Fireworks emitted a non-object stream event.");
      handleChunk(parsed);
    };

    const processLine = (rawLine: string) => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line === "") {
        dispatchEvent();
        return;
      }
      if (line.startsWith(":")) return;
      if (line.startsWith("data:")) {
        let value = line.slice(5);
        if (value.startsWith(" ")) value = value.slice(1);
        eventData.push(value);
      }
    };

    while (!done) {
      const read = await reader.read();
      if (read.done) break;
      buffer += decoder.decode(read.value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0 && !done) {
        processLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    }
    if (!done) {
      buffer += decoder.decode();
      if (buffer) processLine(buffer);
      dispatchEvent();
    }
    const endedAt = runtime.now();
    completed = true;

    const metrics: {
      latencyMs?: Measured<number>;
      totalLatencyMs?: Measured<number>;
      ttftMs?: Measured<number>;
      outputTokensPerSec?: Measured<number>;
      promptTokens?: Measured<number>;
      completionTokens?: Measured<number>;
      cachedTokens?: Measured<number>;
    } = {};
    const totalLatencyMs = Math.max(0, endedAt - startedAt);
    metrics.totalLatencyMs = measured(totalLatencyMs);
    if (firstDeltaAt !== undefined) {
      const ttftMs = Math.max(0, firstDeltaAt - startedAt);
      metrics.ttftMs = measured(ttftMs);
      if (usage.completionTokens !== undefined) {
        const generationMs = totalLatencyMs - ttftMs;
        if (generationMs > 0) metrics.outputTokensPerSec = measured(usage.completionTokens / (generationMs / 1000));
      }
    }
    if (usage.promptTokens !== undefined) metrics.promptTokens = measured(usage.promptTokens);
    if (usage.completionTokens !== undefined) metrics.completionTokens = measured(usage.completionTokens);
    if (usage.cachedTokens !== undefined) metrics.cachedTokens = measured(usage.cachedTokens);

    const toolCalls = [...toolParts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, part]) => ({ name: part.name, arguments: part.arguments }));
    return {
      ...(responseId === undefined ? {} : { responseId }),
      ...(headerModel !== undefined
        ? { servedModel: headerModel, servedModelSource: "header" as const }
        : chunkModel !== undefined
          ? { servedModel: chunkModel, servedModelSource: "chunk" as const }
          : {}),
      output,
      finishReason,
      toolCalls,
      metrics,
      ...(usage.promptTokens === undefined ? {} : { promptTokens: usage.promptTokens }),
      ...(usage.completionTokens === undefined ? {} : { completionTokens: usage.completionTokens }),
      ...(usage.cachedTokens === undefined ? {} : { cachedTokens: usage.cachedTokens }),
    };
  } catch (error) {
    controller.abort();
    if (timedOut) throw new InferenceError("TIMEOUT", `Fireworks request timed out after ${runtime.timeoutMs}ms.`);
    if (error instanceof InferenceError) throw error;
    throw new InferenceError("TRANSPORT_ERROR", "Fireworks request failed before a response was received.");
  } finally {
    clearTimeout(timer);
    if (reader) {
      try {
        if (!completed) await reader.cancel();
      } catch {
        // The request has already failed; do not replace the sanitized error.
      }
      try {
        reader.releaseLock();
      } catch {
        // A locked reader can already be released by cancellation.
      }
    }
  }
}

/**
 * Executes one live streaming request. Only runParallelReplay decides whether
 * dry-run simulation applies; this function always requires FIREWORKS_API_KEY.
 */
export async function executeInference(
  call: InferenceCall,
  runtimeOptions: InferenceRuntimeOptions = {},
): Promise<InferenceResult> {
  const runtime = runtimeDefaults(runtimeOptions);
  const headers = buildHeaders(call.model, runtime.env);
  const body = JSON.stringify(buildRequestBody(call));
  let attempt = 0;
  let outcome: StreamOutcome | undefined;
  while (!outcome) {
    attempt += 1;
    try {
      outcome = await streamAttempt(call, body, headers, runtime, runtimeOptions.onDelta);
    } catch (error) {
      const normalized = error instanceof InferenceError
        ? error
        : new InferenceError("TRANSPORT_ERROR", "Fireworks request failed before a response was received.");
      if (normalized.retryable && attempt <= runtime.maxRetries) {
        const delayMs = runtime.retryBaseDelayMs * 2 ** (attempt - 1);
        runtimeOptions.onRetry?.({
          attempt,
          delayMs,
          ...(normalized.status === undefined ? {} : { status: normalized.status }),
        });
        await runtime.sleep(delayMs);
        continue;
      }
      throw normalized;
    }
  }

  const servedModel = outcome.servedModel;
  const modelFamily = servedModel ? classifyModelFamily(servedModel) : "unknown";
  const provider = providerForFamily(modelFamily);
  let estimatedCost: RunCost | undefined;
  let claudeBaselineEstimate: RunCost | undefined;
  if (outcome.promptTokens !== undefined && outcome.completionTokens !== undefined) {
    const usage = {
      promptTokens: outcome.promptTokens,
      completionTokens: outcome.completionTokens,
      ...(outcome.cachedTokens === undefined ? {} : { cachedTokens: outcome.cachedTokens }),
    };
    estimatedCost = calculateRunCost(servedModel ?? "", usage);
    claudeBaselineEstimate = calculateClaudeBaselineCost(usage, runtime.claudeBaselineModel);
  }
  return {
    provider,
    requestedModel: call.model,
    ...(outcome.responseId === undefined ? {} : { responseId: outcome.responseId }),
    ...(servedModel === undefined ? {} : { servedModel }),
    output: outcome.output,
    finishReason: outcome.finishReason,
    toolCalls: outcome.toolCalls,
    metrics: outcome.metrics,
    executionMode: "LIVE",
    modelFamily,
    attempts: attempt,
    ...(outcome.servedModelSource === undefined ? {} : { servedModelSource: outcome.servedModelSource }),
    ...(estimatedCost === undefined ? {} : { estimatedCost }),
    ...(claudeBaselineEstimate === undefined ? {} : { claudeBaselineEstimate }),
  };
}

export type ReplayStage = "fast" | "auto" | "claude_baseline" | "claude_escalation";
export type DryRunReason = "REQUESTED" | "MISSING_FIREWORKS_API_KEY";
export type ReplayMode = ComparisonMode;

export type ReplayEvent =
  | { readonly type: "stage_start"; readonly executionMode: ExecutionMode; readonly stage: ReplayStage; readonly traceIds: readonly string[] }
  | { readonly type: "stage_complete"; readonly executionMode: ExecutionMode; readonly stage: ReplayStage; readonly traceIds: readonly string[] }
  | { readonly type: "request_start"; readonly executionMode: ExecutionMode; readonly traceId: string; readonly stage: ReplayStage; readonly requestedModel: string }
  | { readonly type: "delta"; readonly executionMode: ExecutionMode; readonly traceId: string; readonly stage: ReplayStage; readonly content?: string; readonly toolCallDelta?: boolean }
  | { readonly type: "retry"; readonly executionMode: ExecutionMode; readonly traceId: string; readonly stage: ReplayStage; readonly attempt: number; readonly delayMs: number; readonly status?: number }
  | { readonly type: "request_complete"; readonly executionMode: ExecutionMode; readonly traceId: string; readonly stage: ReplayStage; readonly result: InferenceResult }
  | { readonly type: "request_error"; readonly executionMode: ExecutionMode; readonly traceId: string; readonly stage: ReplayStage; readonly error: SerializedInferenceError }
  | { readonly type: "verdict"; readonly executionMode: ExecutionMode; readonly traceId: string; readonly stage?: ReplayStage; readonly verdict: VerificationVerdict };

export interface ServedModelMix {
  /** Completed LIVE requests, including those that omitted a served model. */
  readonly total: number;
  readonly openWeight: number;
  readonly closedClaude: number;
  readonly closedOther: number;
  readonly unknown: number;
  readonly byModel: readonly { readonly servedModel: string; readonly family: ModelFamily; readonly count: number }[];
}

export interface TraceReplayResult {
  readonly traceId: string;
  readonly mode: ComparisonMode;
  readonly executionMode: ExecutionMode;
  /** Primary replay. In nexus_auto mode this is the Auto response. Absent for subjective traces. */
  readonly stage1?: InferenceResult;
  /** Separate Claude escalation replay, when a Stage 1 verification failure triggered it. */
  readonly stage2?: InferenceResult;
  readonly escalated: boolean;
  readonly verdict: VerificationVerdict;
  readonly stage1Error?: SerializedInferenceError;
  readonly stage2Error?: SerializedInferenceError;
}

export interface ReplayCostSummary {
  readonly provenance: "ESTIMATED";
  readonly currency: "USD";
  readonly actualTotalCostUsd: number;
  readonly claudeBaselineTotalCostUsd: number;
  readonly estimatedSavingsUsd: number;
  readonly pricingFallback: boolean;
  readonly complete: boolean;
}

export interface TraceReplayResultWithCost extends TraceReplayResult {
  /** Sum of actual reference costs for executed stages, with the same tokens priced on Claude. */
  readonly costSummary?: ReplayCostSummary;
}

interface CommonReplayOptions {
  readonly concurrency?: number;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  /** Simulation is used only when true or when FIREWORKS_API_KEY is absent. */
  readonly dryRun?: boolean;
  readonly onEvent?: (event: ReplayEvent) => void;
  /** Explicit Claude model through Nexus. Defaults to claude-opus-5-5. */
  readonly claudeModel?: string;
  /** Claude reference model used for the 100%-Claude cost comparison. */
  readonly costBaselineModel?: string;
  /** Fireworks Ultra-fast open-weight replay model. Defaults to deepseek-v4p1-flash-1214. */
  readonly openModel?: OpenReplayModel;
}

export interface OpenWithClaudeEscalationOptions extends CommonReplayOptions {
  readonly mode?: "open_with_claude_escalation";
  readonly traces: readonly TraceRecord[];
  /** Defaults to true. Set false for an open-model-only benchmark arm. */
  readonly escalateFailures?: boolean;
}

export interface NexusAutoReplayOptions extends CommonReplayOptions {
  readonly mode: "nexus_auto";
  readonly traces: readonly TraceRecord[];
}

export interface CustomVerificationOptions {
  readonly approvedTools?: readonly string[];
  readonly destructiveTools?: readonly string[];
  readonly toolFloatTolerance?: number;
  readonly refundCap?: number;
  readonly maxLatencyMs?: number;
  readonly numericInvariants?: readonly NumericInvariant[];
}

export interface LiveCustomPromptOptions extends CommonReplayOptions {
  readonly mode: "live_custom_prompt";
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly schema?: JsonObject | boolean;
  readonly tools?: readonly FunctionToolDefinition[];
  readonly groundingContext?: string;
  readonly maxTokens?: number;
  readonly verification?: CustomVerificationOptions;
}

export type ParallelReplayOptions =
  | OpenWithClaudeEscalationOptions
  | NexusAutoReplayOptions
  | LiveCustomPromptOptions;

export interface OpenWithClaudeEscalationResult {
  readonly mode: "open_with_claude_escalation";
  readonly executionMode: ExecutionMode;
  readonly dryRunReason?: DryRunReason;
  readonly results: readonly TraceReplayResultWithCost[];
  readonly servedModelMix: ServedModelMix;
}

export interface NexusAutoReplayResult {
  readonly mode: "nexus_auto";
  readonly executionMode: ExecutionMode;
  readonly dryRunReason?: DryRunReason;
  readonly results: readonly TraceReplayResultWithCost[];
  readonly servedModelMix: ServedModelMix;
}

export interface CustomRaceErrors {
  readonly claude_baseline?: SerializedInferenceError;
  readonly fast?: SerializedInferenceError;
  readonly auto?: SerializedInferenceError;
}

export interface LiveCustomPromptResult {
  readonly mode: "live_custom_prompt";
  readonly executionMode: ExecutionMode;
  readonly dryRunReason?: DryRunReason;
  readonly baseline: InferenceResult | null;
  readonly fast: InferenceResult | null;
  readonly auto: InferenceResult | null;
  readonly fastVerdict: VerificationVerdict;
  readonly autoVerdict: VerificationVerdict;
  readonly errors?: CustomRaceErrors;
  readonly servedModelMix: ServedModelMix;
}

export type ParallelReplayResult =
  | OpenWithClaudeEscalationResult
  | NexusAutoReplayResult
  | LiveCustomPromptResult;

interface ResolvedCommon {
  readonly concurrency: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryBaseDelayMs: number;
  readonly claudeModel: string;
  readonly costBaselineModel: string;
  readonly openModel: OpenReplayModel;
  readonly executionMode: ExecutionMode;
  readonly dryRunReason?: DryRunReason;
  readonly onEvent?: (event: ReplayEvent) => void;
  readonly runtime: InferenceRuntimeOptions;
}

function resolveCommon(options: CommonReplayOptions, dependencies: InferenceDependencies): ResolvedCommon {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new InferenceError("CONFIG_ERROR", "concurrency must be a positive integer.");
  if (!finiteNonNegative(timeoutMs) || timeoutMs === 0) throw new InferenceError("CONFIG_ERROR", "timeoutMs must be positive.");
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) throw new InferenceError("CONFIG_ERROR", "maxRetries must be a non-negative integer.");
  if (!finiteNonNegative(retryBaseDelayMs)) throw new InferenceError("CONFIG_ERROR", "retryBaseDelayMs must be non-negative.");

  const claudeModel = options.claudeModel?.trim() || DEFAULT_CLAUDE_ESCALATION_MODEL;
  if (classifyModelFamily(claudeModel) !== "closed_claude") {
    throw new InferenceError(
      "CONFIG_ERROR",
      "claudeModel must be an explicit Claude model ID through Nexus; Auto has no forced-Claude escalation flag.",
    );
  }
  const costBaselineModel = options.costBaselineModel?.trim() || DEFAULT_CLAUDE_BASELINE_MODEL;
  if (classifyModelFamily(costBaselineModel) !== "closed_claude") {
    throw new InferenceError("CONFIG_ERROR", "costBaselineModel must be a Claude reference model.");
  }
  const openModel = options.openModel ?? DEFAULT_OPEN_REPLAY_MODEL;
  if (!OPEN_REPLAY_MODELS.includes(openModel)) {
    throw new InferenceError("CONFIG_ERROR", "openModel must be one of the configured Fireworks open-weight replay models.");
  }
  const env = readEnv(dependencies.env);
  const dryRunReason: DryRunReason | undefined = options.dryRun === true
    ? "REQUESTED"
    : !env.FIREWORKS_API_KEY?.trim()
      ? "MISSING_FIREWORKS_API_KEY"
      : undefined;
  return {
    concurrency,
    timeoutMs,
    maxRetries,
    retryBaseDelayMs,
    claudeModel,
    costBaselineModel,
    openModel,
    executionMode: dryRunReason ? "DRY_RUN_SIMULATED" : "LIVE",
    ...(dryRunReason ? { dryRunReason } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    runtime: {
      ...dependencies,
      env,
      timeoutMs,
      maxRetries,
      retryBaseDelayMs,
      claudeBaselineModel: costBaselineModel,
    },
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function traceCall(trace: TraceRecord, model: string, maxTokens?: number): InferenceCall {
  const format = trace.contract?.outputFormat ?? "json";
  return {
    model,
    messages: trace.messages,
    ...(trace.tools?.length ? { tools: trace.tools } : {}),
    ...(format === "json" && trace.contract?.schema !== undefined ? { schema: trace.contract.schema } : {}),
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}

function simulatedResult(trace: TraceRecord, model: string): InferenceResult {
  const requestedFamily = classifyModelFamily(model);
  return {
    provider: providerForFamily(requestedFamily),
    requestedModel: model,
    output: trace.baseline.output,
    finishReason: trace.baseline.finishReason,
    toolCalls: trace.baseline.toolCalls.map((call) => ({ ...call })),
    executionMode: "DRY_RUN_SIMULATED",
    modelFamily: "unknown",
    attempts: 0,
  };
}

interface ArmOutcome {
  readonly result?: InferenceResult;
  readonly error?: SerializedInferenceError;
}

async function runArm(
  traceId: string,
  stage: ReplayStage,
  call: InferenceCall,
  common: ResolvedCommon,
): Promise<ArmOutcome> {
  const emit = common.onEvent;
  emit?.({ type: "request_start", executionMode: "LIVE", traceId, stage, requestedModel: call.model });
  try {
    const result = await executeInference(call, {
      ...common.runtime,
      onDelta: (delta) => emit?.({
        type: "delta",
        executionMode: "LIVE",
        traceId,
        stage,
        ...(delta.content === undefined ? {} : { content: delta.content }),
        ...(delta.toolCallDelta ? { toolCallDelta: true } : {}),
      }),
      onRetry: (retry) => emit?.({
        type: "retry",
        executionMode: "LIVE",
        traceId,
        stage,
        attempt: retry.attempt,
        delayMs: retry.delayMs,
        ...(retry.status === undefined ? {} : { status: retry.status }),
      }),
    });
    emit?.({ type: "request_complete", executionMode: "LIVE", traceId, stage, result });
    return { result };
  } catch (error) {
    const serialized = serializeError(error);
    emit?.({ type: "request_error", executionMode: "LIVE", traceId, stage, error: serialized });
    return { error: serialized };
  }
}

function aggregateCostSummary(
  actualRuns: readonly (InferenceResult | undefined)[],
  primaryRuns: readonly (InferenceResult | undefined)[],
): ReplayCostSummary | undefined {
  const completedActual = actualRuns.filter((run): run is InferenceResult => run !== undefined);
  if (!completedActual.length) return undefined;
  const pricedActual = completedActual.filter((run) => run.estimatedCost !== undefined);
  const pricedBaseline = primaryRuns.filter(
    (run): run is InferenceResult => run?.claudeBaselineEstimate !== undefined,
  );
  const actual = pricedActual.reduce((sum, run) => sum + run.estimatedCost!.totalCostUsd, 0);
  // A 100%-Claude baseline is one Claude call per trace, using the primary
  // request's measured tokens, not a hypothetical Claude call for a retry too.
  const baseline = pricedBaseline.reduce((sum, run) => sum + run.claudeBaselineEstimate!.totalCostUsd, 0);
  const round = (value: number) => Math.round((value + Number.EPSILON) * 1e12) / 1e12;
  return {
    provenance: "ESTIMATED",
    currency: "USD",
    actualTotalCostUsd: round(actual),
    claudeBaselineTotalCostUsd: round(baseline),
    estimatedSavingsUsd: round(baseline - actual),
    pricingFallback: pricedActual.some((run) => run.estimatedCost!.pricingFallback),
    complete: pricedActual.length === completedActual.length && pricedBaseline.length === primaryRuns.length,
  };
}

function buildServedModelMix(results: readonly InferenceResult[]): ServedModelMix {
  const live = results.filter((result) => result.executionMode === "LIVE");
  const counts = new Map<string, { family: ModelFamily; count: number }>();
  let openWeight = 0;
  let closedClaude = 0;
  let closedOther = 0;
  let unknown = 0;
  for (const result of live) {
    if (result.modelFamily === "open_weight") openWeight += 1;
    else if (result.modelFamily === "closed_claude") closedClaude += 1;
    else if (result.modelFamily === "closed_other") closedOther += 1;
    else unknown += 1;
    if (result.servedModel) {
      const existing = counts.get(result.servedModel);
      counts.set(result.servedModel, { family: result.modelFamily, count: (existing?.count ?? 0) + 1 });
    }
  }
  return {
    total: live.length,
    openWeight,
    closedClaude,
    closedOther,
    unknown,
    byModel: [...counts.entries()]
      .map(([servedModel, value]) => ({ servedModel, family: value.family, count: value.count }))
      .sort((a, b) => a.servedModel.localeCompare(b.servedModel)),
  };
}

interface Stage1State {
  readonly trace: TraceRecord;
  readonly effectiveTrace: TraceRecord;
  readonly subjective: boolean;
  readonly stage1?: InferenceResult;
  readonly error?: SerializedInferenceError;
  readonly preliminary?: VerificationVerdict;
}

async function replayTraces(
  options: OpenWithClaudeEscalationOptions | NexusAutoReplayOptions,
  dependencies: InferenceDependencies,
): Promise<OpenWithClaudeEscalationResult | NexusAutoReplayResult> {
  const common = resolveCommon(options, dependencies);
  const mode: "open_with_claude_escalation" | "nexus_auto" = options.mode === "nexus_auto" ? "nexus_auto" : "open_with_claude_escalation";
  const emit = common.onEvent;
  const ids = new Set<string>();
  for (const trace of options.traces) {
    if (!trace.id.trim()) throw new InferenceError("CONFIG_ERROR", "Every trace must have an id.");
    if (ids.has(trace.id)) throw new InferenceError("CONFIG_ERROR", "Trace ids must be unique within a replay.");
    ids.add(trace.id);
  }

  const primaryStage: ReplayStage = mode === "nexus_auto" ? "auto" : "fast";
  const primaryModel = mode === "nexus_auto" ? NEXUS_AUTO_MODEL : common.openModel;
  const executionMode = common.executionMode;
  emit?.({ type: "stage_start", executionMode, stage: primaryStage, traceIds: options.traces.map((trace) => trace.id) });

  const states = await mapWithConcurrency(options.traces, common.concurrency, async (original): Promise<Stage1State> => {
    const effectiveTrace: TraceRecord = original.mode === mode ? original : { ...original, mode };
    // Open replay skips subjective work entirely. Nexus Auto still sends every
    // trace so its live served-model mix is representative; the verifier then
    // classifies subjective traces UNVERIFIABLE_SUBJECTIVE without certifying.
    if (effectiveTrace.verifiable !== true && mode !== "nexus_auto") {
      return { trace: original, effectiveTrace, subjective: true, preliminary: verifyTrace(effectiveTrace, effectiveTrace.baseline) };
    }
    if (executionMode === "DRY_RUN_SIMULATED") {
      const stage1 = simulatedResult(effectiveTrace, primaryModel);
      emit?.({ type: "request_start", executionMode, traceId: original.id, stage: primaryStage, requestedModel: primaryModel });
      emit?.({ type: "request_complete", executionMode, traceId: original.id, stage: primaryStage, result: stage1 });
      return { trace: original, effectiveTrace, subjective: false, stage1, preliminary: verifyTrace(effectiveTrace, stage1) };
    }
    const arm = await runArm(original.id, primaryStage, traceCall(effectiveTrace, primaryModel), common);
    if (!arm.result) return { trace: original, effectiveTrace, subjective: false, error: arm.error };
    return {
      trace: original,
      effectiveTrace,
      subjective: false,
      stage1: arm.result,
      preliminary: verifyTrace(effectiveTrace, arm.result),
    };
  });
  emit?.({ type: "stage_complete", executionMode, stage: primaryStage, traceIds: options.traces.map((trace) => trace.id) });

  const escalationIndexes: number[] = [];
  const escalationEnabled = mode === "open_with_claude_escalation" && !("escalateFailures" in options && options.escalateFailures === false);
  if (escalationEnabled && executionMode === "LIVE") {
    states.forEach((state, index) => {
      if (!state.subjective && state.stage1 && state.error === undefined && (state.preliminary?.diffs.length ?? 0) > 0) {
        escalationIndexes.push(index);
      }
    });
  }

  const stage2ByIndex = new Map<number, ArmOutcome>();
  if (escalationIndexes.length) {
    const escalationIds = escalationIndexes.map((index) => states[index].trace.id);
    emit?.({ type: "stage_start", executionMode, stage: "claude_escalation", traceIds: escalationIds });
    const escalations = await mapWithConcurrency(escalationIndexes, common.concurrency, async (stateIndex) => {
      const state = states[stateIndex];
      return runArm(
        state.trace.id,
        "claude_escalation",
        traceCall(state.effectiveTrace, common.claudeModel),
        common,
      );
    });
    escalationIndexes.forEach((stateIndex, position) => stage2ByIndex.set(stateIndex, escalations[position]));
    emit?.({ type: "stage_complete", executionMode, stage: "claude_escalation", traceIds: escalationIds });
  }

  const results: TraceReplayResultWithCost[] = states.map((state, index) => {
    const traceId = state.trace.id;
    if (state.subjective && !state.stage1) {
      const verdict = state.preliminary ?? verifyTrace(state.effectiveTrace, state.effectiveTrace.baseline);
      emit?.({ type: "verdict", executionMode, traceId, verdict });
      return { traceId, mode, executionMode, escalated: false, verdict };
    }
    if (executionMode === "DRY_RUN_SIMULATED") {
      const verdict = state.preliminary ?? verifyTrace(state.effectiveTrace, state.effectiveTrace.baseline);
      emit?.({ type: "verdict", executionMode, traceId, verdict });
      return {
        traceId,
        mode,
        executionMode,
        ...(state.stage1 ? { stage1: state.stage1 } : {}),
        escalated: false,
        verdict,
      };
    }
    if (!state.stage1) {
      const verdict: VerificationVerdict = {
        traceId,
        status: "BLOCKED_PIN_BASELINE",
        diffs: [],
        reasons: [`Stage 1 inference failed: ${state.error?.message ?? "unknown error"}`],
      };
      emit?.({ type: "verdict", executionMode, traceId, verdict });
      return {
        traceId,
        mode,
        executionMode,
        escalated: false,
        verdict,
        ...(state.error ? { stage1Error: state.error } : {}),
      };
    }
    const escalation = stage2ByIndex.get(index);
    if (escalation && !escalation.result) {
      const preliminary = state.preliminary!;
      const verdict: VerificationVerdict = {
        traceId,
        status: "BLOCKED_PIN_BASELINE",
        diffs: preliminary.diffs,
        reasons: [...preliminary.reasons, `Claude escalation inference failed: ${escalation.error?.message ?? "unknown error"}`],
      };
      emit?.({ type: "verdict", executionMode, traceId, verdict });
      return {
        traceId,
        mode,
        executionMode,
        stage1: state.stage1,
        escalated: true,
        verdict,
        ...(escalation.error ? { stage2Error: escalation.error } : {}),
      };
    }
    const verdict = escalation?.result
      ? verifyTrace(state.effectiveTrace, state.stage1, escalation.result)
      : state.preliminary ?? verifyTrace(state.effectiveTrace, state.stage1);
    const costSummary = aggregateCostSummary([state.stage1, escalation?.result], [state.stage1]);
    emit?.({ type: "verdict", executionMode, traceId, verdict });
    return {
      traceId,
      mode,
      executionMode,
      stage1: state.stage1,
      ...(escalation?.result ? { stage2: escalation.result } : {}),
      escalated: escalation !== undefined,
      verdict,
      ...(costSummary ? { costSummary } : {}),
    };
  });

  const allRuns = results.flatMap((result) => [result.stage1, result.stage2]).filter((run): run is InferenceResult => run !== undefined);
  const base = {
    executionMode,
    ...(common.dryRunReason ? { dryRunReason: common.dryRunReason } : {}),
    results,
    servedModelMix: buildServedModelMix(allRuns),
  };
  return mode === "nexus_auto" ? { mode, ...base } : { mode, ...base };
}

function placeholderResult(model: string): InferenceResult {
  return {
    provider: providerForFamily(classifyModelFamily(model)),
    requestedModel: model,
    output: "",
    finishReason: null,
    toolCalls: [],
    executionMode: "DRY_RUN_SIMULATED",
    modelFamily: "unknown",
    attempts: 0,
  };
}

function blockedVerdict(reason: string, diffs: VerificationVerdict["diffs"] = []): VerificationVerdict {
  return { traceId: "live-custom-prompt", status: "BLOCKED_PIN_BASELINE", diffs, reasons: [reason] };
}

async function raceCustomPrompt(
  options: LiveCustomPromptOptions,
  dependencies: InferenceDependencies,
): Promise<LiveCustomPromptResult> {
  const common = resolveCommon(options, dependencies);
  if (!options.prompt.trim()) throw new InferenceError("CONFIG_ERROR", "prompt must not be empty.");
  if (options.maxTokens !== undefined && (!Number.isSafeInteger(options.maxTokens) || options.maxTokens <= 0)) {
    throw new InferenceError("CONFIG_ERROR", "maxTokens must be a positive integer.");
  }
  const executionMode = common.executionMode;
  const base = {
    mode: "live_custom_prompt" as const,
    executionMode,
    ...(common.dryRunReason ? { dryRunReason: common.dryRunReason } : {}),
  };
  if (executionMode === "DRY_RUN_SIMULATED") {
    const reason = "Dry-run simulation does not generate a live Claude baseline or candidate outputs.";
    const fastVerdict = blockedVerdict(reason);
    const autoVerdict = blockedVerdict(reason);
    common.onEvent?.({ type: "verdict", executionMode, traceId: "live-custom-prompt", stage: "fast", verdict: fastVerdict });
    common.onEvent?.({ type: "verdict", executionMode, traceId: "live-custom-prompt", stage: "auto", verdict: autoVerdict });
    return {
      ...base,
      baseline: placeholderResult(common.claudeModel),
      fast: placeholderResult(common.openModel),
      auto: placeholderResult(NEXUS_AUTO_MODEL),
      fastVerdict,
      autoVerdict,
      servedModelMix: buildServedModelMix([]),
    };
  }

  const messages: readonly TraceMessage[] = [
    ...(options.systemPrompt?.trim() ? [{ role: "system" as const, content: options.systemPrompt }] : []),
    { role: "user", content: options.prompt },
  ];
  const callFor = (model: string): InferenceCall => ({
    model,
    messages,
    ...(options.tools?.length ? { tools: options.tools } : {}),
    ...(options.schema === undefined ? {} : { schema: options.schema }),
    ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
  });
  const traceId = "live-custom-prompt";
  const [baselineArm, fastArm, autoArm] = await Promise.all([
    runArm(traceId, "claude_baseline", callFor(common.claudeModel), common),
    runArm(traceId, "fast", callFor(common.openModel), common),
    runArm(traceId, "auto", callFor(NEXUS_AUTO_MODEL), common),
  ]);
  const baseline = baselineArm.result ?? null;
  const fast = fastArm.result ?? null;
  const auto = autoArm.result ?? null;
  const errors: {
    claude_baseline?: SerializedInferenceError;
    fast?: SerializedInferenceError;
    auto?: SerializedInferenceError;
  } = {
    ...(baselineArm.error ? { claude_baseline: baselineArm.error } : {}),
    ...(fastArm.error ? { fast: fastArm.error } : {}),
    ...(autoArm.error ? { auto: autoArm.error } : {}),
  };
  const allRuns = [baseline, fast, auto].filter((run): run is InferenceResult => run !== null);
  const servedModelMix = buildServedModelMix(allRuns);

  if (!baseline) {
    const reason = `Live Claude baseline failed: ${baselineArm.error?.message ?? "unknown error"}`;
    const fastVerdict = blockedVerdict(reason);
    const autoVerdict = blockedVerdict(reason);
    common.onEvent?.({ type: "verdict", executionMode, traceId, stage: "fast", verdict: fastVerdict });
    common.onEvent?.({ type: "verdict", executionMode, traceId, stage: "auto", verdict: autoVerdict });
    return {
      ...base,
      baseline: null,
      fast,
      auto,
      fastVerdict,
      autoVerdict,
      errors,
      servedModelMix,
    };
  }
  if (baseline.modelFamily !== "closed_claude" || !baseline.servedModel) {
    const reason = "Live baseline response did not identify an actual Claude served model; parity cannot be certified.";
    const fastVerdict = blockedVerdict(reason);
    const autoVerdict = blockedVerdict(reason);
    common.onEvent?.({ type: "verdict", executionMode, traceId, stage: "fast", verdict: fastVerdict });
    common.onEvent?.({ type: "verdict", executionMode, traceId, stage: "auto", verdict: autoVerdict });
    return {
      ...base,
      baseline,
      fast,
      auto,
      fastVerdict,
      autoVerdict,
      errors,
      servedModelMix,
    };
  }

  const outputFormat = options.schema !== undefined
    ? "json"
    : baseline.output.trim() === "" && baseline.toolCalls.length > 0
      ? "tool_calls"
      : "exact_text";
  const contract: NonNullable<TraceRecord["contract"]> = {
    outputFormat,
    ...(options.schema === undefined ? {} : { schema: options.schema }),
    ...options.verification,
  };
  const trace: TraceRecord = {
    id: traceId,
    mode: "live_custom_prompt",
    taskType: "live_custom_prompt",
    verifiable: true,
    messages,
    ...(options.groundingContext === undefined ? {} : { groundingContext: options.groundingContext }),
    ...(options.tools?.length ? { tools: options.tools } : {}),
    baseline,
    contract,
  };
  const fastVerdict = fast
    ? verifyTrace(trace, fast)
    : blockedVerdict(`Fireworks open-weight request failed: ${fastArm.error?.message ?? "unknown error"}`);
  const autoVerdict = auto
    ? verifyTrace(trace, auto)
    : blockedVerdict(`Nexus Auto request failed: ${autoArm.error?.message ?? "unknown error"}`);
  common.onEvent?.({ type: "verdict", executionMode, traceId, stage: "fast", verdict: fastVerdict });
  common.onEvent?.({ type: "verdict", executionMode, traceId, stage: "auto", verdict: autoVerdict });
  return {
    ...base,
    baseline,
    fast,
    auto,
    fastVerdict,
    autoVerdict,
    ...(Object.keys(errors).length ? { errors } : {}),
    servedModelMix,
  };
}

/**
 * Runs a bounded-concurrency live replay, or an explicitly stamped dry-run
 * simulation when FIREWORKS_API_KEY is absent or dryRun is true.
 */
export async function runParallelReplay(
  options: OpenWithClaudeEscalationOptions,
  dependencies?: InferenceDependencies,
): Promise<OpenWithClaudeEscalationResult>;
export async function runParallelReplay(
  options: NexusAutoReplayOptions,
  dependencies?: InferenceDependencies,
): Promise<NexusAutoReplayResult>;
export async function runParallelReplay(
  options: LiveCustomPromptOptions,
  dependencies?: InferenceDependencies,
): Promise<LiveCustomPromptResult>;
export async function runParallelReplay(
  options: ParallelReplayOptions,
  dependencies: InferenceDependencies = {},
): Promise<ParallelReplayResult> {
  if (options.mode === "live_custom_prompt") return raceCustomPrompt(options, dependencies);
  return replayTraces(options, dependencies);
}
