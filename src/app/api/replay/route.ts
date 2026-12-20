import { canonicalJson, sha256 } from "@/lib/canonical";
import { compileArtifacts } from "@/lib/compiler";
import { DATASETS } from "@/lib/datasets";
import {
  DEFAULT_CLAUDE_ESCALATION_MODEL, DEFAULT_CONCURRENCY, InferenceError, OPEN_REPLAY_MODELS,
  runParallelReplay, type InferenceResult, type ReplayEvent, type SerializedInferenceError,
} from "@/lib/fireworks";
import { classifyModelFamily } from "@/lib/pricing";
import { jsonError, readJsonBody, sseEvent, SSE_HEADERS } from "@/lib/sse";
import { normalizeTrace } from "@/lib/trace-parser";
import type { TraceRecord, VerificationVerdict } from "@/lib/types";
import { clusterTraces, verifyTrace } from "@/lib/verifier";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

type ReplayMode = "open_with_claude_escalation" | "nexus_auto";
interface ReplayConfig {
  runId: string;
  mode: ReplayMode;
  traces: TraceRecord[];
  dataset: { id: string; title: string; contentHash: string; replayInputHash: string } | null;
  fastModel: (typeof OPEN_REPLAY_MODELS)[number];
  escalationModel: string;
  concurrency: number;
  latencySlaMs: number | null;
  executionMode: "LIVE" | "DRY_RUN_SIMULATED";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function sseFailure(message: string, status = 400) {
  return new Response(Buffer.from(sseEvent("error", { message })), { status, headers: SSE_HEADERS });
}

function validate(body: unknown): ReplayConfig | string {
  if (!isObject(body)) return "Expected a JSON object.";
  const hasDataset = body.datasetId !== undefined && body.datasetId !== null;
  const hasCustom = body.customTraces !== undefined && body.customTraces !== null;
  if (hasDataset === hasCustom) return "Provide exactly one of datasetId or customTraces.";
  let traces: TraceRecord[];
  let dataset: ReplayConfig["dataset"] = null;
  if (hasDataset) {
    if (typeof body.datasetId !== "string") return "datasetId must be a string.";
    const suite = DATASETS.find(entry => entry.id === body.datasetId);
    if (!suite) return "Unknown datasetId.";
    traces = [...suite.traces];
    dataset = { id: suite.id, title: suite.title, contentHash: suite.contentHash, replayInputHash: suite.replayInputHash };
  } else {
    if (!Array.isArray(body.customTraces) || !body.customTraces.length || body.customTraces.length > 100) {
      return "customTraces must contain between 1 and 100 traces.";
    }
    traces = [];
    for (const [index, raw] of body.customTraces.entries()) {
      try { traces.push(normalizeTrace(raw)); } catch (error) {
        return `customTraces[${index}]: ${error instanceof Error ? error.message : "Invalid trace."}`;
      }
    }
  }
  const mode = body.mode ?? "open_with_claude_escalation";
  if (mode !== "open_with_claude_escalation" && mode !== "nexus_auto") return "mode must be open_with_claude_escalation or nexus_auto.";
  const fastModel = body.fastModel ?? OPEN_REPLAY_MODELS[0];
  if (typeof fastModel !== "string" || !OPEN_REPLAY_MODELS.includes(fastModel as typeof OPEN_REPLAY_MODELS[number])) {
    return "fastModel is not an enabled Fireworks open-weight replay model.";
  }
  const escalationModel = body.escalationModel ?? DEFAULT_CLAUDE_ESCALATION_MODEL;
  if (typeof escalationModel !== "string" || !/^claude-[a-z0-9.-]{1,96}$/.test(escalationModel) ||
      classifyModelFamily(escalationModel) !== "closed_claude") return "escalationModel must be an explicit Claude model ID.";
  const concurrency = body.concurrency ?? DEFAULT_CONCURRENCY;
  if (typeof concurrency !== "number" || !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    return "concurrency must be an integer between 1 and 32.";
  }
  let latencySlaMs: number | null = null;
  if (body.latencySlaMs !== undefined && body.latencySlaMs !== null) {
    if (typeof body.latencySlaMs !== "number" || !Number.isFinite(body.latencySlaMs) || body.latencySlaMs <= 0 || body.latencySlaMs > 600_000) {
      return "latencySlaMs must be a positive number no greater than 600000.";
    }
    latencySlaMs = body.latencySlaMs;
  }
  const effective = latencySlaMs === null ? traces : traces.map(trace => trace.verifiable
    ? { ...trace, contract: { ...(trace.contract ?? {}), maxLatencyMs: latencySlaMs } } : trace);
  return {
    runId: crypto.randomUUID(), mode, traces: effective,
    dataset: dataset ? { ...dataset, replayInputHash: sha256(canonicalJson(effective)) } : null,
    fastModel: fastModel as ReplayConfig["fastModel"], escalationModel, concurrency, latencySlaMs,
    executionMode: process.env.FIREWORKS_API_KEY?.trim() ? "LIVE" : "DRY_RUN_SIMULATED",
  };
}

export async function POST(request: Request) {
  let body: unknown;
  try { body = await readJsonBody(request, 4 * 1024 * 1024); }
  catch (error) { return jsonError(error instanceof Error ? error.message : "Invalid request.", 400); }
  const config = validate(body);
  if (typeof config === "string") return sseFailure(config);

  let closed = false;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const send = (event: string, data: unknown) => {
    if (closed || !controller) return;
    try { controller.enqueue(sseEvent(event, data)); } catch { closed = true; }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(next) {
      controller = next;
      void execute(config, send).finally(() => {
        if (closed) return;
        closed = true;
        try { controller?.close(); } catch { /* Stream already closed by the client. */ }
      });
    },
    cancel() { closed = true; },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}

async function execute(config: ReplayConfig, send: (event: string, data: unknown) => void) {
  const { runId, mode, traces } = config;
  const startedAt = new Date().toISOString();
  send("run_start", {
    type: "run_start", runId, mode, executionMode: config.executionMode,
    dataset: config.dataset ? { id: config.dataset.id, title: config.dataset.title, contentHash: config.dataset.contentHash } : null,
    traceCount: traces.length, traceIds: traces.map(trace => trace.id), fastModel: config.fastModel, escalationModel: config.escalationModel,
    concurrency: config.concurrency, latencySlaMs: config.latencySlaMs, startedAt,
  });
  const effective = new Map(traces.map(trace => [trace.id, trace.mode === mode ? trace : { ...trace, mode }]));
  const primary = new Map<string, {
    stage1?: InferenceResult; preliminary?: VerificationVerdict; error?: SerializedInferenceError; emitted: boolean;
  }>();
  const escalated = new Map<string, { result?: InferenceResult; error?: SerializedInferenceError }>();
  const onEvent = (event: ReplayEvent) => {
    if (event.type === "request_complete" && (event.stage === "fast" || event.stage === "auto")) {
      const trace = effective.get(event.traceId);
      if (!trace) return;
      const preliminary = verifyTrace(trace, event.result);
      primary.set(event.traceId, { stage1: event.result, preliminary, emitted: true });
      send("trace_result", { type: "trace_result", runId, traceId: event.traceId, trace,
        result: event.result, verdict: preliminary, preliminary: true, executionMode: event.executionMode });
    } else if (event.type === "request_complete" && event.stage === "claude_escalation") {
      escalated.set(event.traceId, { ...escalated.get(event.traceId), result: event.result });
    } else if (event.type === "request_error" && event.stage === "claude_escalation") {
      escalated.set(event.traceId, { ...escalated.get(event.traceId), error: event.error });
    } else if (event.type === "request_error" && (event.stage === "fast" || event.stage === "auto")) {
      primary.set(event.traceId, { ...primary.get(event.traceId), error: event.error, emitted: primary.get(event.traceId)?.emitted ?? false });
    } else if (event.type === "verdict") {
      const trace = effective.get(event.traceId);
      if (!trace) return;
      const earlier = primary.get(event.traceId);
      if (!earlier?.emitted) {
        primary.set(event.traceId, { ...earlier, emitted: true });
        send("trace_result", { type: "trace_result", runId, traceId: event.traceId, trace,
          result: earlier?.stage1 ?? null, verdict: event.verdict, preliminary: false,
          error: earlier?.error ?? null, executionMode: event.executionMode });
      }
      if (mode === "open_with_claude_escalation" && (earlier?.preliminary?.diffs.length ?? 0) > 0) {
        const finalArm = escalated.get(event.traceId);
        const executed = [earlier?.stage1, finalArm?.result].filter((run): run is InferenceResult => !!run);
        const priced = executed.filter(run => run.estimatedCost);
        const baseline = earlier?.stage1?.claudeBaselineEstimate;
        const actual = priced.reduce((sum, run) => sum + run.estimatedCost!.totalCostUsd, 0);
        const round = (value: number) => Math.round((value + Number.EPSILON) * 1e12) / 1e12;
        const costSummary = executed.length > 0 && priced.length === executed.length && baseline ? {
          provenance: "ESTIMATED" as const, currency: "USD" as const, actualTotalCostUsd: round(actual),
          claudeBaselineTotalCostUsd: baseline.totalCostUsd, estimatedSavingsUsd: round(baseline.totalCostUsd - actual),
          pricingFallback: priced.some(run => run.estimatedCost!.pricingFallback), complete: true,
        } : undefined;
        send("escalation_result", { type: "escalation_result", runId, traceId: event.traceId, trace,
          stage1: earlier?.stage1 ?? null, result: finalArm?.result ?? null, verdict: event.verdict,
          error: finalArm?.error ?? null, costSummary: costSummary ?? null, executionMode: event.executionMode });
      }
    }
  };
  try {
    const shared = { traces, openModel: config.fastModel, claudeModel: config.escalationModel, concurrency: config.concurrency, onEvent };
    const result = mode === "nexus_auto"
      ? await runParallelReplay({ mode: "nexus_auto", ...shared })
      : await runParallelReplay({ mode: "open_with_claude_escalation", ...shared });
    const completedAt = new Date().toISOString();
    const artifacts = result.executionMode === "LIVE" ? compileArtifacts({
      traces, results: result.results, completedAt, fastModel: config.fastModel, claudeModel: config.escalationModel,
      ...(config.dataset ? { dataset: { contentHash: config.dataset.contentHash, replayInputHash: config.dataset.replayInputHash } } : {}),
    }) : null;
    const byId = new Map(traces.map(trace => [trace.id, trace]));
    const clusters = clusterTraces(result.results.map(entry => ({ trace: byId.get(entry.traceId)!, verdict: entry.verdict })));
    send("run_complete", {
      type: "run_complete", runId, mode, executionMode: result.executionMode, dryRunReason: result.dryRunReason ?? null,
      startedAt, completedAt,
      dataset: config.dataset ? { id: config.dataset.id, title: config.dataset.title, contentHash: config.dataset.contentHash } : null,
      result, artifacts, clusters,
    });
  } catch (error) {
    send("error", { type: "error", runId,
      message: error instanceof InferenceError ? error.message : "Replay failed before artifacts could be compiled." });
  }
}
