import { findNodeAtLocation, parseTree, type Node, type ParseError } from "jsonc-parser";
import { classifyModelFamily } from "./pricing";
import type { CandidateRunResult, FunctionToolDefinition, JsonObject, RunMetrics, ToolCall, TraceMessage, TraceRecord } from "./types";
import { isJsonObject, parseStrictJson } from "./verifier/json";

export interface TraceImportError { readonly line: number; readonly message: string }
export interface TraceImportResult { readonly traces: TraceRecord[]; readonly errors: TraceImportError[] }
type Obj = Record<string, unknown>;
const roles = new Set(["system", "developer", "user", "assistant", "tool"]);
const modes = new Set(["open_with_claude_escalation", "nexus_auto", "live_custom_prompt"]);
export const object = (value: unknown): Obj | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Obj : undefined;
const text = (value: unknown) => typeof value === "string" && value.trim() ? value : undefined;
const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
function decode(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return parseStrictJson(value, false); } catch { return value; }
}
const body = (value: unknown) => object(decode(value));

function calls(value: unknown): ToolCall[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("Tool calls must be an array.");
  return value.map((raw) => {
    const call = object(raw);
    const fn = object(call?.function) ?? call;
    const name = text(fn?.name);
    if (!name || typeof fn?.arguments !== "string") throw new Error("Tool calls require a name and raw arguments.");
    return { name, arguments: fn.arguments };
  });
}

export function parseMessages(value: unknown): TraceMessage[] {
  if (!Array.isArray(value) || !value.length) throw new Error("Messages must be a nonempty array.");
  return value.map((raw) => {
    const msg = object(raw);
    if (!msg || typeof msg.role !== "string" || !roles.has(msg.role)) throw new Error("Unsupported message role.");
    const role = msg.role as TraceMessage["role"];
    let content = msg.content;
    if (Array.isArray(content) && content.every((part) => object(part)?.type === "text" && typeof object(part)?.text === "string")) {
      content = content.map((part) => object(part)?.text).join("");
    }
    if (content === null && role === "assistant" && Array.isArray(msg.tool_calls)) content = "";
    if (typeof content !== "string") throw new Error("Only text message content is supported for verification.");
    const toolCallId = text(msg.tool_call_id);
    if (role === "tool" && !toolCallId) throw new Error("Tool result is missing tool_call_id.");
    const toolCalls = calls(msg.tool_calls).map((fn, i) => {
      const id = text(object((msg.tool_calls as unknown[])[i])?.id);
      if (role !== "assistant" || !id) throw new Error("Historical tool calls require an assistant role and ID.");
      return { id, type: "function" as const, function: fn };
    });
    return { role, content, name: text(msg.name), tool_call_id: toolCallId, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) };
  });
}

export function parseTools(value: unknown): FunctionToolDefinition[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("Tools must be an array.");
  const seen = new Set<string>();
  return value.map((raw) => {
    const entry = object(raw);
    const fn = object(entry?.function);
    if (entry?.type !== "function" || !fn || typeof fn.name !== "string" ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(fn.name) || seen.has(fn.name) ||
        (fn.parameters !== undefined && !object(fn.parameters))) throw new Error("Invalid or duplicate function tool definition.");
    seen.add(fn.name);
    return { type: "function", function: { name: fn.name, description: text(fn.description),
      parameters: fn.parameters as JsonObject | undefined, strict: typeof fn.strict === "boolean" ? fn.strict : undefined } };
  });
}

function measurement(value: unknown, rawAllowed: boolean) {
  const explicit = object(value);
  const n = explicit?.provenance === "MEASURED" ? numeric(explicit.value) : rawAllowed ? numeric(value) : undefined;
  return n === undefined ? undefined : { provenance: "MEASURED" as const, value: n };
}

export function parseChatCompletion(raw: unknown, requestedModel?: string, servedHeader?: string): CandidateRunResult {
  const response = body(raw);
  const choice = Array.isArray(response?.choices) ? object(response.choices[0]) : undefined;
  const message = object(choice?.message);
  if (!response || !choice || !message) throw new Error("Expected a completed chat response with a message.");
  const concrete = (value: unknown) => {
    const model = text(value);
    return model && !/^(?:accounts\/fireworks\/routers\/)?(?:auto|firerouter)$/i.test(model) ? model : undefined;
  };
  const model = concrete(servedHeader) ?? concrete(response.model);
  const family = classifyModelFamily(model ?? "");
  const toolCalls = calls(message.tool_calls);
  const output = typeof message.content === "string" ? message.content : message.content === null && toolCalls.length ? "" : undefined;
  if (output === undefined || !(typeof choice.finish_reason === "string" || choice.finish_reason === null)) {
    throw new Error("Response is missing output or finish reason.");
  }
  const usage = object(response.usage);
  return {
    provider: family === "closed_claude" ? "anthropic" : family === "open_weight" ? "fireworks" : "other",
    requestedModel: text(requestedModel) ?? model ?? "",
    servedModel: model,
    responseId: text(response.id),
    output, finishReason: choice.finish_reason, toolCalls,
    metrics: { promptTokens: measurement(usage?.prompt_tokens, true), completionTokens: measurement(usage?.completion_tokens, true),
      cachedTokens: measurement(object(usage?.prompt_tokens_details)?.cached_tokens, true) },
  };
}

function normalizeContract(raw: Obj, schema: unknown): TraceRecord["contract"] {
  const contract = object(raw.contract);
  if (raw.contract !== undefined && !contract) throw new Error("Contract must be an object.");
  const selected = schema ?? contract?.schema;
  if (selected !== undefined && typeof selected !== "boolean" && !object(selected)) throw new Error("Expected a JSON Schema object or boolean.");
  const format = contract?.outputFormat;
  if (format !== undefined && format !== "json" && format !== "exact_text" && format !== "tool_calls") throw new Error("Unsupported contract output format.");
  const list = (key: string) => {
    const value = contract?.[key];
    if (value !== undefined && (!Array.isArray(value) || !value.every((item) => text(item)))) throw new Error("Invalid contract tool list.");
    return value as string[] | undefined;
  };
  const number = (key: string) => {
    const value = contract?.[key];
    if (value !== undefined && numeric(value) === undefined) throw new Error("Invalid contract numeric setting.");
    return value as number | undefined;
  };
  const rules = contract?.numericInvariants;
  if (rules !== undefined && (!Array.isArray(rules) || !rules.every((item) => {
    const rule = object(item);
    return rule && typeof rule.path === "string" && ["min", "max", "equals"].every(
      (key) => rule[key] === undefined || (typeof rule[key] === "number" && Number.isFinite(rule[key])),
    ) && (rule.integer === undefined || typeof rule.integer === "boolean");
  }))) throw new Error("Invalid numeric invariants.");
  return !contract && selected === undefined ? undefined : {
    schema: selected as JsonObject | boolean | undefined, outputFormat: format,
    approvedTools: list("approvedTools"), destructiveTools: list("destructiveTools"),
    maxLatencyMs: number("maxLatencyMs"), toolFloatTolerance: number("toolFloatTolerance"), refundCap: number("refundCap"),
    numericInvariants: rules as NonNullable<TraceRecord["contract"]>["numericInvariants"],
  };
}

export function normalizeTrace(raw: unknown): TraceRecord {
  const row = object(raw);
  if (!row) throw new Error("Trace row must be an object.");
  const metadata = object(row.metadata) ?? {};
  const native = row.baseline !== undefined || row.baselineOutput !== undefined;
  const helicone = row.request_body !== undefined || row.response_body !== undefined || row.requestBody !== undefined;
  const langfuseGeneration = Array.isArray(row.observations)
    ? row.observations.find((entry) => object(entry)?.type === "GENERATION" && object(entry)?.output != null)
    : undefined;
  const generation = object(langfuseGeneration) ?? row;
  const input = decode(generation.input ?? row.input);
  const envelope = body(row.request ?? row.request_body ?? row.requestBody) ?? object(input);
  const request = body(envelope?.body) ?? envelope;
  const responseEnvelope = row.response ?? row.response_body ?? row.responseBody ?? generation.output;
  const responseRaw = body(responseEnvelope)?.body ?? responseEnvelope;
  const response = body(responseRaw);
  const id = text(row.id ?? row.request_id ?? row.requestId ?? row.traceId);
  if (!id) throw new Error("Trace ID is required.");
  if (native && typeof row.verifiable !== "boolean") throw new Error("Native rows require a boolean verifiable field.");
  const messages = parseMessages(row.messages ?? request?.messages ?? input);
  const tools = parseTools(row.tools ?? request?.tools);
  const schemaWrapper = object(object(request?.response_format)?.json_schema);
  const contract = normalizeContract(native ? row : metadata,
    row.expectedSchema ?? metadata.expectedSchema ?? schemaWrapper?.schema ?? object(request?.response_format)?.schema);
  const mode = row.mode ?? "open_with_claude_escalation";
  if (typeof mode !== "string" || !modes.has(mode)) throw new Error("Unknown comparison mode.");
  let baseline: CandidateRunResult;
  if (!native && Array.isArray(response?.choices)) baseline = parseChatCompletion(response, text(request?.model));
  else {
    const saved = object(row.baseline);
    const model = text(saved?.requestedModel ?? row.baselineModel ?? generation.model ?? row.model ?? request?.model);
    const rawOutput = saved?.output ?? row.baselineOutput ?? responseRaw;
    const genMessage = object(decode(rawOutput));
    const isAssistant = genMessage?.role === "assistant";
    const toolCalls = calls(saved?.toolCalls ?? row.baselineToolCalls ?? (isAssistant ? genMessage?.tool_calls : undefined));
    const output = isAssistant && (typeof genMessage?.content === "string" || genMessage?.content === null && toolCalls.length)
      ? genMessage?.content ?? "" : typeof rawOutput === "string" ? rawOutput : object(rawOutput) || Array.isArray(rawOutput)
        ? JSON.stringify(rawOutput) : native && toolCalls.length ? "" : undefined;
    if (!model || output === undefined) throw new Error("Baseline model and output are required.");
    const metric = object(saved?.metrics);
    const importedUsage = object(generation.usageDetails ?? generation.usage);
    const provider = saved?.provider;
    if (provider !== undefined && provider !== "anthropic" && provider !== "fireworks" && provider !== "other") throw new Error("Unsupported baseline provider.");
    const finish = saved ? saved.finishReason : row.baselineFinishReason ?? generation.finishReason ?? object(rawOutput)?.finish_reason ?? (native && row.baselineKind === "SYNTHETIC_REFERENCE" ? "stop" : null);
    if (finish !== null && typeof finish !== "string") throw new Error("Invalid baseline finish reason.");
    const metrics: RunMetrics = {
      latencyMs: measurement(metric?.latencyMs ?? row.baselineLatencyMs, false),
      totalLatencyMs: measurement(metric?.totalLatencyMs, false),
      costUsd: measurement(metric?.costUsd ?? row.baselineCostUsd, false),
      promptTokens: measurement(metric?.promptTokens ?? importedUsage?.input, !native),
      completionTokens: measurement(metric?.completionTokens ?? importedUsage?.output, !native),
    };
    baseline = {
      requestedModel: model, servedModel: text(saved?.servedModel),
      provider: provider ?? (classifyModelFamily(model) === "closed_claude" ? "anthropic" : "other"),
      output, finishReason: finish, toolCalls, responseId: text(saved?.responseId), metrics,
    };
  }
  if (!baseline.requestedModel) throw new Error("Baseline model is required.");
  if (!native && helicone) {
    // Helicone's request-level latency is explicitly in milliseconds.
    const latency = measurement(row.latency, true);
    if (latency) baseline = { ...baseline, metrics: { ...baseline.metrics, totalLatencyMs: latency } };
  }
  return { id, mode: mode as TraceRecord["mode"], taskType: text(row.taskType ?? metadata.taskType) ?? "imported",
    verifiable: native ? row.verifiable === true : (row.verifiable ?? metadata.verifiable) === true && contract !== undefined,
    messages, tools, contract, baseline, groundingContext: text(row.groundingContext ?? metadata.groundingContext) };
}

const maxBytes = 8 * 1024 * 1024;
export function parseTraceFile(content: string, filename = "traces.jsonl"): TraceImportResult {
  const traces: TraceRecord[] = [], errors: TraceImportError[] = [];
  if (content.length > maxBytes) return { traces, errors: [{ line: 1, message: "Trace file exceeds the import limit." }] };
  const seen = new Set<string>();
  const source = content.replace(/^\uFEFF/, "");
  function ingest(raw: string, line: number) {
    try {
      let decoded: unknown;
      try { decoded = parseStrictJson(raw, false); } catch { throw new Error("Invalid JSON trace row."); }
      const trace = normalizeTrace(decoded);
      if (seen.has(trace.id)) throw new Error("Duplicate trace ID.");
      seen.add(trace.id);
      traces.push(trace);
    } catch (error) {
      errors.push({ line, message: error instanceof Error ? error.message : "Invalid trace." });
    }
  }
  if (/\.jsonl$/i.test(filename)) {
    source.split(/\r?\n/).forEach((row, i) => { if (row.trim()) ingest(row, i + 1); });
  } else if (/\.json$/i.test(filename)) {
    const parseErrors: ParseError[] = [];
    const root = parseTree(source, parseErrors, { disallowComments: true });
    const starts = [0];
    for (let i = 0; i < source.length; i++) if (source[i] === "\n") starts.push(i + 1);
    const lineAt = (offset: number) => {
      let low = 0, high = starts.length;
      while (low + 1 < high) { const m = (low + high) >> 1; if (starts[m] <= offset) low = m; else high = m; }
      return low + 1;
    };
    if (parseErrors.length || !root) return { traces, errors: [{ line: lineAt(parseErrors[0]?.offset ?? 0), message: "Invalid JSON document." }] };
    const container = root.type === "array" ? root : ["traces", "data", "requests", "observations"].map(
      (key) => findNodeAtLocation(root, [key]),
    ).find((node) => node?.type === "array");
    (container ? container.children ?? [] : [root]).forEach((row: Node) =>
      ingest(source.slice(row.offset, row.offset + row.length), lineAt(row.offset)));
  } else errors.push({ line: 1, message: "Only .json and .jsonl are supported." });
  return { traces, errors };
}
