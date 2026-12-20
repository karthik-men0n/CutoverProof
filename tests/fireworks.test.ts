import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CLAUDE_ESCALATION_MODEL,
  DEFAULT_CONCURRENCY,
  DEFAULT_OPEN_REPLAY_MODEL,
  executeInference,
  FIREWORKS_CHAT_COMPLETIONS_URL,
  runParallelReplay,
  type InferenceEnvironment,
  type ReplayEvent,
} from "../src/lib/fireworks";
import { OPEN_WEIGHT_REFERENCE_PRICING } from "../src/lib/pricing";
import type { CandidateRunResult, FunctionToolDefinition, JsonObject, TraceRecord } from "../src/lib/types";

// Synthetic fixtures only. None of the token counts, timings, IDs, or outputs below are telemetry.
const ENV: InferenceEnvironment = {
  FIREWORKS_API_KEY: "synthetic-fireworks-credential",
  ANTHROPIC_API_KEY: "synthetic-anthropic-credential",
};
const BASELINE_JSON = '{"state":"ok"}';
const STATE_SCHEMA: JsonObject = {
  type: "object",
  properties: { state: { type: "string", enum: ["ok", "pending"] } },
  required: ["state"],
  additionalProperties: false,
};
const LOOKUP_TOOL: FunctionToolDefinition = {
  type: "function",
  function: {
    name: "lookup_order",
    description: "Look up an order by ID.",
    parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
};

interface MockCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: Record<string, unknown>;
  readonly signal: AbortSignal | null | undefined;
}

function mockFetch(handler: (call: MockCall) => Response | Promise<Response>) {
  const calls: MockCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const parsed: unknown = JSON.parse(String(init?.body ?? "{}"));
    const call: MockCall = {
      url: String(input),
      method: init?.method ?? "GET",
      headers,
      body: parsed !== null && typeof parsed === "object" ? parsed as Record<string, unknown> : {},
      signal: init?.signal,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

interface StreamOptions {
  readonly id?: string;
  readonly model?: string;
  readonly headerModel?: string;
  readonly status?: number;
  readonly state?: { t: number };
  readonly times?: readonly number[];
  readonly onDone?: () => void;
}

function streamResponse(events: readonly (string | Record<string, unknown>)[], options: StreamOptions = {}): Response {
  const encoder = new TextEncoder();
  let index = 0;
  let finished = false;
  const finish = () => {
    if (!finished) {
      finished = true;
      options.onDone?.();
    }
  };
  const reader = {
    async read() {
      if (options.state && options.times) {
        options.state.t = options.times[Math.min(index, options.times.length - 1)] ?? options.state.t;
      }
      if (index >= events.length) {
        finish();
        return { done: true, value: undefined };
      }
      const event = events[index];
      index += 1;
      const data = typeof event === "string" ? event : JSON.stringify(event);
      return { done: false, value: encoder.encode(`data: ${data}\n\n`) };
    },
    async cancel() {
      finish();
    },
    releaseLock() {
      finish();
    },
  };
  const status = options.status ?? 200;
  const headers = new Headers(options.headerModel ? { "x-firerouter-served-model": options.headerModel } : {});
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    body: { getReader: () => reader, cancel: async () => undefined },
  } as unknown as Response;
}

function outputResponse(
  output: string,
  options: StreamOptions & {
    readonly promptTokens?: number;
    readonly completionTokens?: number;
    readonly cachedTokens?: number;
    readonly finishReason?: string;
  } = {},
): Response {
  const id = options.id ?? "resp-fixture";
  const model = options.model ?? "glm-5p3-flash";
  const finishReason = options.finishReason ?? "stop";
  const midpoint = Math.max(1, Math.floor(output.length / 2));
  const pieces = output.length > 2 ? [output.slice(0, midpoint), output.slice(midpoint)] : [output];
  const promptTokens = options.promptTokens ?? 10;
  const completionTokens = options.completionTokens ?? 5;
  const cachedTokens = options.cachedTokens ?? 0;
  const chunk = (delta: Record<string, unknown>, finish: string | null) => ({
    id,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  return streamResponse([
    chunk({ role: "assistant" }, null),
    ...pieces.map((piece) => chunk({ content: piece }, null)),
    chunk({}, finishReason),
    {
      id,
      model,
      choices: [],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        prompt_tokens_details: { cached_tokens: cachedTokens },
      },
    },
    "[DONE]",
  ], options);
}

const baseline: CandidateRunResult = {
  provider: "anthropic",
  requestedModel: "claude-opus-5-5",
  servedModel: "claude-opus-5-5",
  responseId: "recorded-baseline",
  output: BASELINE_JSON,
  finishReason: "stop",
  toolCalls: [],
};

function makeTrace(id: string, patch: Partial<TraceRecord> = {}): TraceRecord {
  return {
    id,
    mode: "open_with_claude_escalation",
    taskType: "order-status",
    verifiable: true,
    messages: [{ role: "user", content: `Return the JSON order state for fixture ${id}.` }],
    baseline: { ...baseline, responseId: `recorded-${id}` },
    contract: { schema: STATE_SCHEMA },
    ...patch,
  };
}

function traceIdFromCall(call: MockCall): string {
  const messages = Array.isArray(call.body.messages) ? call.body.messages : [];
  const first = messages[0] as { content?: unknown } | undefined;
  return typeof first?.content === "string" ? first.content.split(" ").at(-1)?.replace(/\.$/, "") ?? "" : "";
}

describe("streaming inference telemetry", () => {
  it("measures TTFT, total latency, tok/s and usage from the live stream and prefers the served-model header", async () => {
    const state = { t: 0 };
    const events = [
      { id: "resp-timed", model: "auto", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
      { id: "resp-timed", model: "auto", choices: [{ index: 0, delta: { content: '{"state":' }, finish_reason: null }] },
      { id: "resp-timed", model: "auto", choices: [{ index: 0, delta: { content: '"ok"}' }, finish_reason: null }] },
      { id: "resp-timed", model: "auto", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      {
        id: "resp-timed",
        model: "auto",
        choices: [],
        usage: { prompt_tokens: 12, completion_tokens: 55, prompt_tokens_details: { cached_tokens: 4 } },
      },
      "[DONE]",
    ];
    const { fetchImpl, calls } = mockFetch(() => streamResponse(events, {
      state,
      times: [20, 200, 600, 1000, 1200, 1300],
      headerModel: "accounts/fireworks/models/glm-5p3-flash",
    }));
    const deltas: string[] = [];
    const result = await executeInference(
      { model: "auto", messages: [{ role: "user", content: "Synthetic timing request." }] },
      { fetchImpl, env: ENV, now: () => state.t, onDelta: (delta) => { if (delta.content) deltas.push(delta.content); } },
    );

    expect(result.metrics?.ttftMs).toEqual({ provenance: "MEASURED", value: 200 });
    expect(result.metrics?.totalLatencyMs).toEqual({ provenance: "MEASURED", value: 1300 });
    expect(result.metrics?.outputTokensPerSec?.provenance).toBe("MEASURED");
    expect(result.metrics?.outputTokensPerSec?.value).toBeCloseTo(50, 10);
    expect(result.metrics?.promptTokens).toEqual({ provenance: "MEASURED", value: 12 });
    expect(result.metrics?.completionTokens).toEqual({ provenance: "MEASURED", value: 55 });
    expect(result.metrics?.cachedTokens).toEqual({ provenance: "MEASURED", value: 4 });
    expect(result).toMatchObject({
      executionMode: "LIVE",
      provider: "fireworks",
      requestedModel: "auto",
      servedModel: "accounts/fireworks/models/glm-5p3-flash",
      servedModelSource: "header",
      modelFamily: "open_weight",
      responseId: "resp-timed",
      finishReason: "stop",
      output: BASELINE_JSON,
      attempts: 1,
    });
    expect(result.estimatedCost).toMatchObject({
      provenance: "ESTIMATED",
      pricingFallback: false,
      cachedInputTokens: 4,
      uncachedInputTokens: 8,
      totalCostUsd: 0.00002882,
    });
    expect(result.claudeBaselineEstimate?.totalCostUsd).toBeCloseTo(0.0011328, 12);
    expect(deltas).toEqual(['{"state":', '"ok"}']);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: FIREWORKS_CHAT_COMPLETIONS_URL,
      method: "POST",
      body: {
        model: "auto",
        messages: [{ role: "user", content: "Synthetic timing request." }],
        stream: true,
        stream_options: { include_usage: true },
      },
    });
    expect(calls[0].headers.get("authorization")).toBe(`Bearer ${ENV.FIREWORKS_API_KEY}`);
    expect(calls[0].headers.get("x-anthropic-api-key")).toBe(ENV.ANTHROPIC_API_KEY);
    expect(JSON.stringify({ result, deltas })).not.toContain(ENV.FIREWORKS_API_KEY!);
    expect(JSON.stringify({ result, deltas })).not.toContain(ENV.ANTHROPIC_API_KEY!);
  });

  it("uses the chunk model when the header is absent and counts the first non-empty tool-call delta as TTFT", async () => {
    const state = { t: 0 };
    const events = [
      { id: "resp-tool", model: "deepseek-v4p1-flash-1214", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
      {
        id: "resp-tool",
        model: "deepseek-v4p1-flash-1214",
        choices: [{
          index: 0,
          delta: { tool_calls: [{ index: 0, id: "call-fixture", type: "function", function: { name: "lookup_order", arguments: '{"id":' } }] },
          finish_reason: null,
        }],
      },
      {
        id: "resp-tool",
        model: "deepseek-v4p1-flash-1214",
        choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"ORD-1"}' } }] }, finish_reason: null }],
      },
      { id: "resp-tool", model: "deepseek-v4p1-flash-1214", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      { id: "resp-tool", model: "deepseek-v4p1-flash-1214", choices: [], usage: { prompt_tokens: 20, completion_tokens: 10 } },
      "[DONE]",
    ];
    const { fetchImpl } = mockFetch(() => streamResponse(events, { state, times: [10, 90, 300, 600, 1000, 1100] }));
    const seen: Array<{ content?: string; toolCallDelta?: boolean }> = [];
    const result = await executeInference(
      {
        model: DEFAULT_OPEN_REPLAY_MODEL,
        messages: [{ role: "user", content: "Synthetic tool request." }],
        tools: [LOOKUP_TOOL],
      },
      { fetchImpl, env: ENV, now: () => state.t, onDelta: (delta) => seen.push(delta) },
    );
    expect(result.servedModel).toBe("deepseek-v4p1-flash-1214");
    expect(result.servedModelSource).toBe("chunk");
    expect(result.modelFamily).toBe("open_weight");
    expect(result.finishReason).toBe("tool_calls");
    expect(result.output).toBe("");
    expect(result.toolCalls).toEqual([{ name: "lookup_order", arguments: '{"id":"ORD-1"}' }]);
    expect(result.metrics?.ttftMs).toEqual({ provenance: "MEASURED", value: 90 });
    expect(result.metrics?.totalLatencyMs).toEqual({ provenance: "MEASURED", value: 1100 });
    expect(result.metrics?.outputTokensPerSec?.value).toBeCloseTo(10 / 1.01, 10);
    expect(result.metrics?.cachedTokens).toBeUndefined();
    expect(result.estimatedCost?.assumptions).toContain("cachedTokens was absent; all prompt tokens were priced at the uncached input rate.");
    expect(seen).toEqual([{ toolCallDelta: true }, { toolCallDelta: true }]);
  });

  it("leaves tok/s absent instead of dividing by zero when TTFT equals total latency", async () => {
    const state = { t: 0 };
    const events = [
      { id: "resp-instant", model: "glm-5p3-flash", choices: [{ index: 0, delta: { content: "{}" }, finish_reason: "stop" }] },
      { id: "resp-instant", model: "glm-5p3-flash", choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
      "[DONE]",
    ];
    const { fetchImpl } = mockFetch(() => streamResponse(events, { state, times: [100, 100, 100] }));
    const result = await executeInference(
      { model: DEFAULT_OPEN_REPLAY_MODEL, messages: [{ role: "user", content: "Synthetic instant request." }] },
      { fetchImpl, env: ENV, now: () => state.t },
    );
    expect(result.metrics?.ttftMs?.value).toBe(100);
    expect(result.metrics?.totalLatencyMs?.value).toBe(100);
    expect(result.metrics?.outputTokensPerSec).toBeUndefined();
  });
});

describe("credentials and request safety", () => {
  it.each([
    ["auto with Anthropic key", "auto", ENV, ENV.ANTHROPIC_API_KEY],
    ["auto without Anthropic key", "auto", { FIREWORKS_API_KEY: ENV.FIREWORKS_API_KEY }, undefined],
    ["Claude model with Anthropic key", "claude-opus-5-5", ENV, ENV.ANTHROPIC_API_KEY],
    ["Claude model without Anthropic key", "claude-opus-5-5", { FIREWORKS_API_KEY: ENV.FIREWORKS_API_KEY }, undefined],
    ["pinned open model with Anthropic key", DEFAULT_OPEN_REPLAY_MODEL, ENV, undefined],
  ])("attaches x-anthropic-api-key only where required: %s", async (_name, model, env, expected) => {
    const { fetchImpl, calls } = mockFetch(() => outputResponse(BASELINE_JSON));
    await executeInference({ model, messages: [{ role: "user", content: "Synthetic header check." }] }, { fetchImpl, env });
    expect(calls[0].headers.get("authorization")).toBe(`Bearer ${ENV.FIREWORKS_API_KEY}`);
    expect(calls[0].headers.get("x-anthropic-api-key")).toBe(expected ?? null);
  });

  it("retries only 429/503 with exponential backoff and records the successful attempt count", async () => {
    let index = 0;
    const { fetchImpl, calls } = mockFetch(() => {
      index += 1;
      if (index === 1) return new Response(null, { status: 503 });
      if (index === 2) return new Response(null, { status: 429 });
      return outputResponse(BASELINE_JSON, { id: "resp-after-retry" });
    });
    const sleep = vi.fn(async () => undefined);
    const retries: Array<{ attempt: number; delayMs: number; status?: number }> = [];
    const result = await executeInference(
      { model: "auto", messages: [{ role: "user", content: "Synthetic retry request." }] },
      { fetchImpl, env: ENV, sleep, maxRetries: 2, retryBaseDelayMs: 125, onRetry: (retry) => retries.push(retry) },
    );
    expect(calls).toHaveLength(3);
    expect(sleep.mock.calls).toEqual([[125], [250]]);
    expect(retries).toEqual([
      { attempt: 1, delayMs: 125, status: 503 },
      { attempt: 2, delayMs: 250, status: 429 },
    ]);
    expect(result.attempts).toBe(3);
    expect(result.responseId).toBe("resp-after-retry");
  });

  it("does not retry non-429/503 HTTP failures or leak credentials in errors", async () => {
    const { fetchImpl, calls } = mockFetch(() => new Response("provider body omitted", { status: 500 }));
    let caught: unknown;
    try {
      await executeInference(
        { model: "auto", messages: [{ role: "user", content: "Synthetic failure." }] },
        { fetchImpl, env: ENV, sleep: async () => undefined },
      );
    } catch (error) {
      caught = error;
    }
    expect(calls).toHaveLength(1);
    expect(caught).toMatchObject({ code: "HTTP_ERROR", status: 500, retryable: false });
    expect(String(caught)).toContain("HTTP 500");
    expect(String(caught)).not.toContain(ENV.FIREWORKS_API_KEY!);
    expect(String(caught)).not.toContain(ENV.ANTHROPIC_API_KEY!);
  });

  it("surfaces exhausted 429 retries as a sanitized HTTP error", async () => {
    const { fetchImpl, calls } = mockFetch(() => new Response(null, { status: 429 }));
    const sleep = vi.fn(async () => undefined);
    let caught: unknown;
    try {
      await executeInference(
        { model: "auto", messages: [{ role: "user", content: "Synthetic rate-limit exhaustion." }] },
        { fetchImpl, env: ENV, sleep, maxRetries: 2, retryBaseDelayMs: 10 },
      );
    } catch (error) { caught = error; }
    expect(calls).toHaveLength(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(caught).toMatchObject({ code: "HTTP_ERROR", status: 429, retryable: true });
    expect(String(caught)).toContain("HTTP 429");
    expect(String(caught)).not.toContain(ENV.FIREWORKS_API_KEY!);
    expect(String(caught)).not.toContain(ENV.ANTHROPIC_API_KEY!);
  });

  it("aborts a stalled request at the per-request timeout without retrying", async () => {
    let attempts = 0;
    const fetchImpl = ((_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    }) as typeof fetch;
    await expect(executeInference(
      { model: "auto", messages: [{ role: "user", content: "Synthetic stalled request." }] },
      { fetchImpl, env: ENV, timeoutMs: 10, maxRetries: 3, sleep: async () => undefined },
    )).rejects.toMatchObject({ code: "TIMEOUT", retryable: false });
    expect(attempts).toBe(1);
  });
});

describe("open-with-Claude escalation replay", () => {
  it("replays Stage 1 in parallel and escalates only failing verifiable traces to Claude through Nexus", async () => {
    const traces = [
      makeTrace("pass"),
      makeTrace("fix"),
      makeTrace("persist"),
      makeTrace("subjective", {
        verifiable: false,
        baseline: { ...baseline, output: "A synthetic poem baseline.", responseId: "recorded-subjective" },
        contract: undefined,
      }),
    ];
    const { fetchImpl, calls } = mockFetch((call) => {
      const id = traceIdFromCall(call);
      const model = String(call.body.model);
      if (model === DEFAULT_OPEN_REPLAY_MODEL) {
        const output = id === "pass" ? BASELINE_JSON : '{"state":"invalid-enum"}';
        return outputResponse(output, {
          id: `open-${id}`,
          model: "deepseek-v4p1-flash-1214",
          headerModel: DEFAULT_OPEN_REPLAY_MODEL,
        });
      }
      if (model === DEFAULT_CLAUDE_ESCALATION_MODEL) {
        const output = id === "fix" ? '{"state":"pending"}' : '{"state":"still-invalid"}';
        return outputResponse(output, {
          id: `claude-${id}`,
          model: DEFAULT_CLAUDE_ESCALATION_MODEL,
          promptTokens: 30,
          completionTokens: 10,
        });
      }
      throw new Error("Unexpected model in fixture.");
    });
    const events: ReplayEvent[] = [];
    const result = await runParallelReplay(
      { traces, claudeModel: DEFAULT_CLAUDE_ESCALATION_MODEL, onEvent: (event) => events.push(event) },
      { fetchImpl, env: ENV },
    );

    expect(result.mode).toBe("open_with_claude_escalation");
    expect(result.executionMode).toBe("LIVE");
    const byId = new Map(result.results.map((entry) => [entry.traceId, entry]));
    expect(byId.get("pass")?.verdict.status).toBe("VERIFIED_SAFE");
    expect(byId.get("pass")?.escalated).toBe(false);
    expect(byId.get("pass")?.stage2).toBeUndefined();
    expect(byId.get("fix")).toMatchObject({
      escalated: true,
      verdict: { status: "ESCALATED_PROVEN", diffs: [{ code: "SCHEMA_VIOLATION" }], escalationDiffs: [] },
      stage1: { executionMode: "LIVE", output: '{"state":"invalid-enum"}' },
      stage2: { executionMode: "LIVE", output: '{"state":"pending"}', requestedModel: "claude-opus-5-5" },
      costSummary: {
        provenance: "ESTIMATED",
        complete: true,
        // Open attempt plus Claude retry vs. one primary-request Claude baseline.
        actualTotalCostUsd: 0.0003245,
        claudeBaselineTotalCostUsd: 0.00014,
        estimatedSavingsUsd: -0.0001845,
      },
    });
    expect(byId.get("persist")?.verdict.status).toBe("BLOCKED_PIN_BASELINE");
    expect(byId.get("persist")?.verdict.escalationDiffs).toEqual([expect.objectContaining({ code: "SCHEMA_VIOLATION" })]);
    expect(byId.get("persist")?.escalated).toBe(true);
    expect(byId.get("subjective")).toMatchObject({ escalated: false, verdict: { status: "UNVERIFIABLE_SUBJECTIVE", diffs: [] } });
    expect(byId.get("subjective")?.stage1).toBeUndefined();
    expect(byId.get("subjective")?.stage2).toBeUndefined();

    expect(calls).toHaveLength(5);
    expect(calls.slice(0, 3).map((call) => call.body.model)).toEqual([
      DEFAULT_OPEN_REPLAY_MODEL,
      DEFAULT_OPEN_REPLAY_MODEL,
      DEFAULT_OPEN_REPLAY_MODEL,
    ]);
    expect(calls.slice(3).map((call) => call.body.model)).toEqual([
      DEFAULT_CLAUDE_ESCALATION_MODEL,
      DEFAULT_CLAUDE_ESCALATION_MODEL,
    ]);
    for (const call of calls.slice(0, 3)) expect(call.headers.get("x-anthropic-api-key")).toBeNull();
    for (const call of calls.slice(3)) {
      expect(call.url).toBe(FIREWORKS_CHAT_COMPLETIONS_URL);
      expect(call.headers.get("authorization")).toBe(`Bearer ${ENV.FIREWORKS_API_KEY}`);
      expect(call.headers.get("x-anthropic-api-key")).toBe(ENV.ANTHROPIC_API_KEY);
    }
    expect(result.servedModelMix).toMatchObject({ total: 5, openWeight: 3, closedClaude: 2, closedOther: 0, unknown: 0 });

    const stageStarts = events.filter((event) => event.type === "stage_start");
    expect(stageStarts).toEqual([
      expect.objectContaining({ stage: "fast", traceIds: ["pass", "fix", "persist", "subjective"] }),
      expect.objectContaining({ stage: "claude_escalation", traceIds: ["fix", "persist"] }),
    ]);
    expect(events.filter((event) => event.type === "delta").length).toBeGreaterThan(0);
    expect(events.filter((event) => event.type === "request_error")).toEqual([]);
    expect(JSON.stringify({ result, events })).not.toContain(ENV.FIREWORKS_API_KEY!);
    expect(JSON.stringify({ result, events })).not.toContain(ENV.ANTHROPIC_API_KEY!);
  });

  it("supports glm-5p3-flash as the Stage 1 open-weight model", async () => {
    const { fetchImpl, calls } = mockFetch(() => outputResponse(BASELINE_JSON, {
      id: "glm-pass",
      headerModel: "accounts/fireworks/models/glm-5p3-flash",
    }));
    const result = await runParallelReplay(
      { traces: [makeTrace("one")], openModel: "accounts/fireworks/models/glm-5p3-flash" },
      { fetchImpl, env: ENV },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].body.model).toBe("accounts/fireworks/models/glm-5p3-flash");
    expect(result.results[0].verdict.status).toBe("VERIFIED_SAFE");
    expect(result.results[0].stage1?.estimatedCost?.pricingModel).toBe("accounts/fireworks/models/glm-5p3-flash");
  });

  it("blocks a Stage 1 transport failure without escalating it as a verification failure", async () => {
    const { fetchImpl, calls } = mockFetch(() => new Response(null, { status: 400 }));
    const result = await runParallelReplay({ traces: [makeTrace("transport-failure")] }, { fetchImpl, env: ENV });
    expect(calls).toHaveLength(1);
    expect(result.results[0]).toMatchObject({
      escalated: false,
      verdict: { status: "BLOCKED_PIN_BASELINE", diffs: [] },
      stage1Error: { code: "HTTP_ERROR", status: 400 },
    });
  });

  it("can run the open model only for benchmarking without escalating deterministic failures", async () => {
    const { fetchImpl, calls } = mockFetch(() => outputResponse('{"state":"invalid-enum"}', { id: "open-only-failure" }));
    const result = await runParallelReplay(
      { traces: [makeTrace("open-only")], escalateFailures: false },
      { fetchImpl, env: ENV },
    );
    expect(calls).toHaveLength(1);
    expect(result.results[0]).toMatchObject({ escalated: false, verdict: { status: "BLOCKED_PIN_BASELINE" } });
    expect(result.results[0].stage2).toBeUndefined();
  });
});

describe("Nexus Auto replay", () => {
  it("sends every trace directly to auto and records the actual open/Claude served-model mix", async () => {
    const traces = [makeTrace("open-served"), makeTrace("claude-served")];
    const { fetchImpl, calls } = mockFetch((call) => {
      const id = traceIdFromCall(call);
      if (id === "claude-served") {
        return outputResponse(BASELINE_JSON, { id: "auto-claude", headerModel: "claude-sonnet-5-5" });
      }
      return outputResponse(BASELINE_JSON, { id: "auto-open", model: "glm-5p3-flash" });
    });
    const result = await runParallelReplay({ mode: "nexus_auto", traces }, { fetchImpl, env: ENV });
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.body.model === "auto")).toBe(true);
    expect(calls.every((call) => call.headers.get("x-anthropic-api-key") === ENV.ANTHROPIC_API_KEY)).toBe(true);
    expect(result.results.map((entry) => entry.verdict.status)).toEqual(["VERIFIED_SAFE", "VERIFIED_SAFE"]);
    expect(result.results.map((entry) => entry.stage1?.servedModel)).toEqual(["glm-5p3-flash", "claude-sonnet-5-5"]);
    expect(result.results.every((entry) => entry.stage2 === undefined && !entry.escalated)).toBe(true);
    expect(result.servedModelMix).toEqual({
      total: 2,
      openWeight: 1,
      closedClaude: 1,
      closedOther: 0,
      unknown: 0,
      byModel: [
        { servedModel: "claude-sonnet-5-5", family: "closed_claude", count: 1 },
        { servedModel: "glm-5p3-flash", family: "open_weight", count: 1 },
      ],
    });
  });

  it("still sends subjective traces to auto for mix accounting but never certifies them", async () => {
    const subjective = makeTrace("subjective-auto", {
      verifiable: false,
      contract: undefined,
      baseline: { ...baseline, output: "A synthetic baseline poem.", responseId: "recorded-subjective-auto" },
    });
    const { fetchImpl, calls } = mockFetch(() => outputResponse("A different synthetic poem.", {
      id: "auto-subjective",
      model: "glm-5p3-flash",
    }));
    const result = await runParallelReplay({ mode: "nexus_auto", traces: [subjective] }, { fetchImpl, env: ENV });
    expect(calls).toHaveLength(1);
    expect(calls[0].body.model).toBe("auto");
    expect(result.results[0]).toMatchObject({
      escalated: false,
      verdict: { status: "UNVERIFIABLE_SUBJECTIVE", diffs: [] },
      stage1: { executionMode: "LIVE", servedModel: "glm-5p3-flash", output: "A different synthetic poem." },
    });
    expect(result.servedModelMix).toMatchObject({ total: 1, openWeight: 1, closedClaude: 0 });
  });
});

describe("bounded concurrency and dry-run fallback", () => {
  it(`caps concurrent streaming requests at the default ${DEFAULT_CONCURRENCY}`, async () => {
    const traces = Array.from({ length: 20 }, (_, index) => makeTrace(`parallel-${index}`));
    let active = 0;
    let maxActive = 0;
    const { fetchImpl, calls } = mockFetch(() => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      return outputResponse(BASELINE_JSON, { id: "parallel", onDone: () => { active -= 1; } });
    });
    const result = await runParallelReplay({ traces }, { fetchImpl, env: ENV });
    expect(calls).toHaveLength(20);
    expect(maxActive).toBe(DEFAULT_CONCURRENCY);
    expect(maxActive).toBe(16);
    expect(active).toBe(0);
    expect(result.results.every((entry) => entry.verdict.status === "VERIFIED_SAFE")).toBe(true);
  });

  it("uses an explicitly stamped simulation without fetch when FIREWORKS_API_KEY is missing", async () => {
    const fetchImpl = vi.fn();
    const result = await runParallelReplay(
      { traces: [makeTrace("dry-pass"), makeTrace("dry-subjective", { verifiable: false, contract: undefined })] },
      { fetchImpl: fetchImpl as unknown as typeof fetch, env: {} },
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result).toMatchObject({ executionMode: "DRY_RUN_SIMULATED", dryRunReason: "MISSING_FIREWORKS_API_KEY" });
    expect(result.servedModelMix.total).toBe(0);
    for (const entry of result.results) {
      expect(entry.executionMode).toBe("DRY_RUN_SIMULATED");
      if (entry.stage1) {
        expect(entry.stage1.executionMode).toBe("DRY_RUN_SIMULATED");
        expect(entry.stage1.metrics).toBeUndefined();
        expect(entry.stage1.estimatedCost).toBeUndefined();
        expect(entry.stage1.servedModel).toBeUndefined();
        expect(entry.stage1.attempts).toBe(0);
      }
      expect(entry.escalated).toBe(false);
    }
    expect(result.results[0].verdict.status).toBe("VERIFIED_SAFE");
    expect(result.results[1].verdict.status).toBe("UNVERIFIABLE_SUBJECTIVE");
  });

  it("honours dryRun:true even with a key and never calls fetch, including for a custom prompt", async () => {
    const fetchImpl = vi.fn();
    const replay = await runParallelReplay(
      { mode: "nexus_auto", traces: [makeTrace("requested-dry")], dryRun: true },
      { fetchImpl: fetchImpl as unknown as typeof fetch, env: ENV },
    );
    expect(replay).toMatchObject({ mode: "nexus_auto", executionMode: "DRY_RUN_SIMULATED", dryRunReason: "REQUESTED" });
    const custom = await runParallelReplay(
      { mode: "live_custom_prompt", prompt: "Return JSON.", schema: STATE_SCHEMA, dryRun: true },
      { fetchImpl: fetchImpl as unknown as typeof fetch, env: ENV },
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(custom).toMatchObject({ executionMode: "DRY_RUN_SIMULATED", dryRunReason: "REQUESTED" });
    expect(custom.baseline?.executionMode).toBe("DRY_RUN_SIMULATED");
    expect(custom.fast?.executionMode).toBe("DRY_RUN_SIMULATED");
    expect(custom.auto?.executionMode).toBe("DRY_RUN_SIMULATED");
    expect(custom.baseline?.metrics).toBeUndefined();
    expect(custom.fastVerdict.status).toBe("BLOCKED_PIN_BASELINE");
    expect(custom.autoVerdict.status).toBe("BLOCKED_PIN_BASELINE");
  });
});

describe("live custom prompt race", () => {
  it("races live Claude, open-weight Fireworks and auto in parallel, applies schema/tools, and verifies against live Claude", async () => {
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { fetchImpl, calls } = mockFetch(async (call) => {
      started += 1;
      if (started === 3) release();
      await gate;
      const model = String(call.body.model);
      if (model === "claude-opus-5-5") {
        return outputResponse(BASELINE_JSON, { id: "live-claude", headerModel: "claude-opus-5-5-20261201", promptTokens: 80, completionTokens: 12 });
      }
      if (model === DEFAULT_OPEN_REPLAY_MODEL) {
        return outputResponse(BASELINE_JSON, { id: "live-fast", headerModel: DEFAULT_OPEN_REPLAY_MODEL, promptTokens: 80, completionTokens: 12 });
      }
      if (model === "auto") {
        return outputResponse(BASELINE_JSON, { id: "live-auto", model: "glm-5p3-flash", promptTokens: 80, completionTokens: 12 });
      }
      throw new Error("Unexpected custom-race model.");
    });
    const events: ReplayEvent[] = [];
    const result = await runParallelReplay(
      {
        mode: "live_custom_prompt",
        prompt: "Return the JSON order state.",
        schema: STATE_SCHEMA,
        tools: [LOOKUP_TOOL],
        groundingContext: "Synthetic context.",
        maxTokens: 128,
        onEvent: (event) => events.push(event),
      },
      { fetchImpl, env: ENV },
    );
    expect(started).toBe(3);
    expect(calls).toHaveLength(3);
    expect(result.executionMode).toBe("LIVE");
    expect(result.fastVerdict.status).toBe("VERIFIED_SAFE");
    expect(result.autoVerdict.status).toBe("VERIFIED_SAFE");
    expect(result.baseline).toMatchObject({ executionMode: "LIVE", modelFamily: "closed_claude", servedModel: "claude-opus-5-5-20261201" });
    expect(result.fast).toMatchObject({ executionMode: "LIVE", modelFamily: "open_weight", servedModel: DEFAULT_OPEN_REPLAY_MODEL });
    expect(result.auto).toMatchObject({ executionMode: "LIVE", modelFamily: "open_weight", servedModel: "glm-5p3-flash" });
    expect(result.servedModelMix).toMatchObject({ total: 3, openWeight: 2, closedClaude: 1, closedOther: 0, unknown: 0 });
    expect(result.baseline?.estimatedCost?.provenance).toBe("ESTIMATED");
    expect(result.fast?.claudeBaselineEstimate?.totalCostUsd).toBeCloseTo(result.baseline?.estimatedCost?.totalCostUsd ?? -1, 12);

    const byModel = new Map(calls.map((call) => [String(call.body.model), call]));
    expect([...byModel.keys()].sort()).toEqual(["accounts/fireworks/models/deepseek-v4p1-flash-1214", "auto", "claude-opus-5-5"].sort());
    for (const call of calls) {
      expect(call.body).toMatchObject({
        stream: true,
        stream_options: { include_usage: true },
        tools: [LOOKUP_TOOL],
        max_tokens: 128,
        response_format: { type: "json_schema", json_schema: { name: "cutoverproof_response", schema: STATE_SCHEMA } },
      });
    }
    expect(byModel.get("claude-opus-5-5")?.headers.get("x-anthropic-api-key")).toBe(ENV.ANTHROPIC_API_KEY);
    expect(byModel.get("auto")?.headers.get("x-anthropic-api-key")).toBe(ENV.ANTHROPIC_API_KEY);
    expect(byModel.get(DEFAULT_OPEN_REPLAY_MODEL)?.headers.get("x-anthropic-api-key")).toBeNull();
    expect(events.filter((event) => event.type === "request_start")).toHaveLength(3);
    expect(events.filter((event) => event.type === "verdict").map((event) => event.stage)).toEqual(["fast", "auto"]);
  });

  it("blocks the fast arm on deterministic schema failure while certifying the matching auto arm", async () => {
    const { fetchImpl } = mockFetch((call) => {
      const model = String(call.body.model);
      if (model === DEFAULT_OPEN_REPLAY_MODEL) return outputResponse('{"state":"not-in-enum"}', { id: "bad-fast", model: "glm-5p3-flash" });
      return outputResponse(BASELINE_JSON, { id: `good-${model}`, model: model === "auto" ? "glm-5p3-flash" : "claude-opus-5-5" });
    });
    const result = await runParallelReplay(
      { mode: "live_custom_prompt", prompt: "Return JSON.", schema: STATE_SCHEMA },
      { fetchImpl, env: ENV },
    );
    expect(result.fastVerdict).toMatchObject({ status: "BLOCKED_PIN_BASELINE", diffs: [{ code: "SCHEMA_VIOLATION" }] });
    expect(result.autoVerdict.status).toBe("VERIFIED_SAFE");
  });

  it("uses exact-text parity when no schema or tool-only baseline is supplied", async () => {
    const { fetchImpl } = mockFetch((call) => {
      const model = String(call.body.model);
      const output = model === DEFAULT_OPEN_REPLAY_MODEL ? "Ship tomorrow." : "Ship today.";
      return outputResponse(output, { id: `text-${model}`, model: model === "auto" ? "glm-5p3-flash" : "claude-opus-5-5" });
    });
    const result = await runParallelReplay(
      { mode: "live_custom_prompt", prompt: "When do we ship?" },
      { fetchImpl, env: ENV },
    );
    expect(result.fastVerdict).toMatchObject({ status: "BLOCKED_PIN_BASELINE", diffs: [{ code: "TEXT_MISMATCH" }] });
    expect(result.autoVerdict.status).toBe("VERIFIED_SAFE");
  });

  it("does not certify parity if the live baseline was not actually served by Claude", async () => {
    const { fetchImpl } = mockFetch(() => outputResponse(BASELINE_JSON, {
      id: "misrouted-baseline",
      headerModel: "accounts/fireworks/models/glm-5p3-flash",
    }));
    const result = await runParallelReplay(
      { mode: "live_custom_prompt", prompt: "Return JSON.", schema: STATE_SCHEMA },
      { fetchImpl, env: ENV },
    );
    expect(result.baseline?.modelFamily).toBe("open_weight");
    expect(result.fastVerdict.status).toBe("BLOCKED_PIN_BASELINE");
    expect(result.autoVerdict.status).toBe("BLOCKED_PIN_BASELINE");
    expect(result.fastVerdict.reasons[0]).toContain("did not identify an actual Claude served model");
    expect(result.servedModelMix).toMatchObject({ total: 3, openWeight: 3, closedClaude: 0 });
  });
});

describe("reference pricing table sanity for engine costs", () => {
  it("contains the five requested open-weight slugs with dated reference prices", () => {
    expect(OPEN_WEIGHT_REFERENCE_PRICING.map((entry) => entry.modelId)).toEqual([
      "accounts/fireworks/models/nemotron-lightning-3p5-30b-a3b",
      "accounts/fireworks/models/glm-5p3-flash",
      "accounts/fireworks/models/deepseek-v4p1-flash-1214",
      "accounts/fireworks/models/minimax-m4",
      "accounts/fireworks/models/kimi-k3p1-pro",
    ]);
    expect(OPEN_WEIGHT_REFERENCE_PRICING.every((entry) => entry.effectiveDate === "2026-12-20")).toBe(true);
  });
});
