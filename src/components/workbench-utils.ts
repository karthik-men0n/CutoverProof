import type {
  InferenceResult, LiveCustomPromptResult, NexusAutoReplayResult, OpenWithClaudeEscalationResult, ReplayCostSummary, SerializedInferenceError,
} from "@/lib/fireworks";
import type { ExecutionMode, FailureCluster, FunctionToolDefinition, JsonObject, RoutingAction, TraceRecord, VerdictStatus, VerificationVerdict } from "@/lib/types";

export type ReplayResult = OpenWithClaudeEscalationResult | NexusAutoReplayResult;
export type ReplayMode = "open_with_claude_escalation" | "nexus_auto";
export type Tone = "emerald" | "amber" | "rose" | "zinc" | "sky";

export interface DatasetMeta { id: string; title: string; traceCount: number; contentHash: string }
export interface HealthInfo {
  ok: true; fireworksConfigured: boolean; anthropicHeaderConfigured: boolean; datasets: DatasetMeta[];
}
export interface RunStartInfo {
  runId: string; mode: ReplayMode; executionMode: ExecutionMode; dataset: { id: string; title: string; contentHash: string } | null;
  traceCount: number; traceIds: string[]; fastModel: string; escalationModel: string; concurrency: number; latencySlaMs: number | null; startedAt: string;
}
export interface RunCompleteInfo {
  runId: string; mode: ReplayMode; executionMode: ExecutionMode; dryRunReason?: string | null;
  startedAt: string; completedAt: string; dataset: { id: string; title: string; contentHash: string } | null;
  result: ReplayResult; artifacts: Record<string, string> | null; clusters: FailureCluster[];
}
export interface ReplayRunRequest {
  datasetId?: string; customTraces?: TraceRecord[]; mode: ReplayMode; fastModel: string;
  escalationModel: string; concurrency: number; latencySlaMs: number | null;
}
export interface TraceTileState {
  traceId: string; trace?: TraceRecord; stage1?: InferenceResult; stage2?: InferenceResult;
  verdict?: VerificationVerdict; preliminary?: boolean; error?: SerializedInferenceError; pulse?: boolean; costSummary?: ReplayCostSummary;
}
export type LiveRaceResponse = Omit<LiveCustomPromptResult, "mode" | "dryRunReason" | "errors"> & {
  ok: true; dryRunReason?: string | null;
  errors?: { claude_baseline?: SerializedInferenceError; fast?: SerializedInferenceError; auto?: SerializedInferenceError } | null;
};
export interface HudSnapshot {
  source: "replay" | "race" | null;
  executionMode: ExecutionMode | null;
  runStatus: "idle" | "running" | "complete" | "error";
  openWeight: number; closedClaude: number; closedOther: number; unknown: number; servedTotal: number;
  throughput: number | null;
  candidateP50: number | null; candidateP95: number | null; candidateLatencySamples: number;
  baselineP50: number | null; baselineP95: number | null; baselineLatencySamples: number;
  speedupP50: number | null; speedupP95: number | null;
  runCostUsd: number | null; claudeBaselineCostUsd: number | null; costComplete: boolean; costSamples: number;
  projectionCostUsd: number | null; projectionBaselineUsd: number | null;
}

export const EMPTY_HUD: HudSnapshot = {
  source: null, executionMode: null, runStatus: "idle",
  openWeight: 0, closedClaude: 0, closedOther: 0, unknown: 0, servedTotal: 0,
  throughput: null, candidateP50: null, candidateP95: null, candidateLatencySamples: 0,
  baselineP50: null, baselineP95: null, baselineLatencySamples: 0, speedupP50: null, speedupP95: null,
  runCostUsd: null, claudeBaselineCostUsd: null, costComplete: false, costSamples: 0,
  projectionCostUsd: null, projectionBaselineUsd: null,
};

export const STATUS_LABELS: Record<VerdictStatus, string> = {
  VERIFIED_SAFE: "VERIFIED SAFE", ESCALATED_PROVEN: "ESCALATED TO CLAUDE",
  BLOCKED_PIN_BASELINE: "BLOCKED", UNVERIFIABLE_SUBJECTIVE: "UNVERIFIABLE",
};
export const STATUS_TONES: Record<VerdictStatus, Tone> = {
  VERIFIED_SAFE: "emerald", ESCALATED_PROVEN: "amber", BLOCKED_PIN_BASELINE: "rose", UNVERIFIABLE_SUBJECTIVE: "zinc",
};
export const ROUTE_LABELS: Record<RoutingAction, string> = {
  ROUTE_FAST_OPEN: "Fast Open", ESCALATE_CLAUDE: "Escalate to Claude", PIN_BASELINE: "Pin Baseline", HUMAN_REVIEW_ONLY: "Human Review",
};
export const ROUTE_TONES: Record<RoutingAction, Tone> = {
  ROUTE_FAST_OPEN: "emerald", ESCALATE_CLAUDE: "amber", PIN_BASELINE: "rose", HUMAN_REVIEW_ONLY: "zinc",
};

export function shortModel(model?: string | null): string {
  if (!model) return "—";
  return model.replace(/^accounts\/fireworks\/(?:models|routers)\//, "");
}
export function formatMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value >= 100 ? Math.round(value).toLocaleString("en-US") : value.toFixed(1)} ms`;
}
export function formatNumber(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value === 0) return "$0.00";
  const abs = Math.abs(value);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : Math.min(10, Math.max(6, 4 - Math.floor(Math.log10(abs))));
  return `${value < 0 ? "-" : ""}$${abs.toFixed(digits)}`;
}
export function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(0)}K`;
  return String(value);
}
export function formatTime(iso?: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString("en-GB", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";
}
export function hashShort(hash?: string): string {
  return hash ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : "—";
}

export function readMeasured(field: { provenance?: string; value?: number } | undefined): number | null {
  return field?.provenance === "MEASURED" && typeof field.value === "number" && Number.isFinite(field.value) ? field.value : null;
}
export function percentile(samples: readonly number[], fraction: number): number | null {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
}
function runLatency(run: InferenceResult): number | null {
  return readMeasured(run.metrics?.totalLatencyMs ?? run.metrics?.latencyMs);
}
function addMix(runs: readonly InferenceResult[]) {
  let openWeight = 0, closedClaude = 0, closedOther = 0, unknown = 0, servedTotal = 0;
  for (const run of runs) {
    if (run.executionMode !== "LIVE") continue;
    if (run.servedModel) servedTotal += 1;
    if (run.modelFamily === "open_weight") openWeight += 1;
    else if (run.modelFamily === "closed_claude") closedClaude += 1;
    else if (run.modelFamily === "closed_other") closedOther += 1;
    else unknown += 1;
  }
  return { openWeight, closedClaude, closedOther, unknown, servedTotal };
}
function commonHud(runs: readonly InferenceResult[], baselineSamples: number[]): HudSnapshot {
  const latencies = runs.map(runLatency).filter((value): value is number => value !== null);
  let completion = 0, generationMs = 0, throughputSamples = 0;
  for (const run of runs) {
    const tokens = readMeasured(run.metrics?.completionTokens);
    const ttft = readMeasured(run.metrics?.ttftMs);
    const total = readMeasured(run.metrics?.totalLatencyMs ?? run.metrics?.latencyMs);
    if (tokens !== null && ttft !== null && total !== null && total - ttft > 0) {
      completion += tokens; generationMs += total - ttft; throughputSamples += 1;
    }
  }
  const candidateP50 = percentile(latencies, 0.5), candidateP95 = percentile(latencies, 0.95);
  const baselineP50 = percentile(baselineSamples, 0.5), baselineP95 = percentile(baselineSamples, 0.95);
  return {
    ...EMPTY_HUD, source: "replay", runStatus: "complete", ...addMix(runs),
    throughput: throughputSamples && generationMs > 0 ? completion / (generationMs / 1000) : null,
    candidateP50, candidateP95, candidateLatencySamples: latencies.length,
    baselineP50, baselineP95, baselineLatencySamples: baselineSamples.length,
    speedupP50: candidateP50 && baselineP50 ? baselineP50 / candidateP50 : null,
    speedupP95: candidateP95 && baselineP95 ? baselineP95 / candidateP95 : null,
  };
}

export function buildReplayHud(input: {
  tiles: ReadonlyMap<string, TraceTileState>; result: ReplayResult | null; executionMode: ExecutionMode | null;
  runStatus: HudSnapshot["runStatus"];
}): HudSnapshot {
  const tileList = [...input.tiles.values()];
  const runs = input.result
    ? input.result.results.flatMap(entry => [entry.stage1, entry.stage2]).filter((run): run is InferenceResult => !!run)
    : tileList.flatMap(tile => [tile.stage1, tile.stage2]).filter((run): run is InferenceResult => !!run);
  const baselineSamples: number[] = [];
  for (const tile of tileList) {
    const measured = readMeasured(tile.trace?.baseline.metrics?.totalLatencyMs ?? tile.trace?.baseline.metrics?.latencyMs);
    if (measured !== null) baselineSamples.push(measured);
  }
  const base = commonHud(runs, baselineSamples);
  let runCostUsd: number | null = null, claudeBaselineCostUsd: number | null = null, costComplete = false, costSamples = 0;
  if (input.result) {
    const executed = input.result.results.filter(entry => entry.stage1 || entry.stage2);
    const summaries = executed.map(entry => entry.costSummary).filter((summary): summary is NonNullable<typeof summary> => !!summary);
    costComplete = executed.length > 0 && executed.every(entry => entry.costSummary?.complete);
    if (summaries.length) {
      runCostUsd = summaries.reduce((sum, summary) => sum + summary.actualTotalCostUsd, 0);
      claudeBaselineCostUsd = summaries.reduce((sum, summary) => sum + summary.claudeBaselineTotalCostUsd, 0);
      costSamples = summaries.length;
    }
  } else {
    const costs = tileList.filter(tile => tile.stage1?.estimatedCost || tile.stage2?.estimatedCost);
    if (costs.length) {
      runCostUsd = costs.reduce((sum, tile) => sum + (tile.stage1?.estimatedCost?.totalCostUsd ?? 0) + (tile.stage2?.estimatedCost?.totalCostUsd ?? 0), 0);
      claudeBaselineCostUsd = costs.reduce((sum, tile) => sum + (tile.stage1?.claudeBaselineEstimate?.totalCostUsd ?? 0), 0);
      costSamples = costs.length;
    }
  }
  const finalMix = input.result ? {
    openWeight: input.result.servedModelMix.openWeight, closedClaude: input.result.servedModelMix.closedClaude,
    closedOther: input.result.servedModelMix.closedOther, unknown: input.result.servedModelMix.unknown,
    servedTotal: input.result.servedModelMix.total,
  } : {};
  return {
    ...base, ...finalMix, source: input.result || runs.length ? "replay" : null, executionMode: input.executionMode, runStatus: input.runStatus,
    runCostUsd, claudeBaselineCostUsd, costComplete, costSamples,
    projectionCostUsd: runCostUsd !== null && costSamples ? runCostUsd / costSamples : null,
    projectionBaselineUsd: claudeBaselineCostUsd !== null && costSamples ? claudeBaselineCostUsd / costSamples : null,
  };
}

export function buildRaceHud(result: LiveRaceResponse): HudSnapshot {
  const candidates = [result.fast, result.auto].filter((run): run is InferenceResult => !!run);
  const baselineLatency = result.baseline ? runLatency(result.baseline) : null;
  const base = commonHud(candidates, baselineLatency === null ? [] : [baselineLatency]);
  const actual = candidates.reduce((sum, run) => sum + (run.estimatedCost?.totalCostUsd ?? 0), 0);
  const baseline = candidates.reduce((sum, run) => sum + (run.claudeBaselineEstimate?.totalCostUsd ?? 0), 0);
  const hasCost = candidates.length > 0 && candidates.every(run => !!run.estimatedCost && !!run.claudeBaselineEstimate);
  return {
    ...base, source: "race", executionMode: result.executionMode, runStatus: "complete",
    runCostUsd: hasCost ? actual : null, claudeBaselineCostUsd: hasCost ? baseline : null,
    costComplete: hasCost, costSamples: hasCost ? candidates.length : 0,
    projectionCostUsd: result.fast?.estimatedCost?.totalCostUsd ?? null,
    projectionBaselineUsd: result.fast?.claudeBaselineEstimate?.totalCostUsd ?? null,
  };
}

export async function readSseStream(response: Response, onEvent: (event: string, data: unknown) => void): Promise<void> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    const text = await response.text();
    let message = `Request failed (HTTP ${response.status}).`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } };
      if (parsed.error?.message) message = parsed.error.message;
    } catch { /* Keep the generic status message. */ }
    throw new Error(message);
  }
  if (!response.body) throw new Error("The server returned an empty stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", eventName = "message", dataLines: string[] = [];
  const dispatch = () => {
    if (dataLines.length) {
      const raw = dataLines.join("\n");
      let data: unknown = raw;
      try { data = JSON.parse(raw); } catch { /* Preserve non-JSON event data as text. */ }
      onEvent(eventName, data);
    }
    eventName = "message"; dataLines = [];
  };
  const line = (raw: string) => {
    const value = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (value === "") { dispatch(); return; }
    if (value.startsWith(":")) return;
    if (value.startsWith("event:")) eventName = value.slice(6).trim();
    else if (value.startsWith("data:")) dataLines.push(value.slice(5).replace(/^ /, ""));
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n");
      while (index >= 0) { line(buffer.slice(0, index)); buffer = buffer.slice(index + 1); index = buffer.indexOf("\n"); }
    }
    buffer += decoder.decode();
    if (buffer) line(buffer);
    dispatch();
  } finally { reader.releaseLock(); }
}

export type { ExecutionMode, FunctionToolDefinition, JsonObject, TraceRecord };
