import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATASETS } from "../src/lib/datasets";
import {
  DEFAULT_MAX_RETRIES, DEFAULT_TIMEOUT_MS, FIREWORKS_CHAT_COMPLETIONS_URL, runParallelReplay,
  type InferenceResult, type NexusAutoReplayResult, type OpenWithClaudeEscalationResult, type TraceReplayResultWithCost,
} from "../src/lib/fireworks";
import { DEFAULT_CLAUDE_BASELINE_MODEL, REFERENCE_PRICING_DATE, REFERENCE_PRICING_METADATA } from "../src/lib/pricing";
import type { TraceRecord, VerdictStatus } from "../src/lib/types";

const FAST_MODEL = "accounts/fireworks/models/deepseek-v4p1-flash-1214" as const;
const CLAUDE_MODEL = DEFAULT_CLAUDE_BASELINE_MODEL;
const AUTO_MODEL = "auto" as const;
const CONCURRENCY = 16;
const OUTPUT_PATH = path.resolve("benchmarks", "latest-run.json");
const STATUSES: readonly VerdictStatus[] = ["VERIFIED_SAFE", "ESCALATED_PROVEN", "BLOCKED_PIN_BASELINE", "UNVERIFIABLE_SUBJECTIVE"];

type BenchmarkTraceResult = TraceReplayResultWithCost & { readonly datasetId: string; readonly taskType: string; readonly verifiable: boolean };
type ReplayResult = OpenWithClaudeEscalationResult | NexusAutoReplayResult;
type ConfigId = "open_only" | "hybrid" | "nexus_auto";

const round = (value: number, digits = 6) => {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};
const measured = (field: { provenance?: string; value?: number } | undefined): number | null =>
  field?.provenance === "MEASURED" && typeof field.value === "number" && Number.isFinite(field.value) ? field.value : null;
const percentile = (samples: readonly number[], fraction: number): number | null => {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return round(sorted[Math.ceil(sorted.length * fraction) - 1]);
};

export function summarizeConfiguration(results: readonly BenchmarkTraceResult[], totalTraces: number) {
  const statusCounts: Record<VerdictStatus, number> = {
    VERIFIED_SAFE: 0, ESCALATED_PROVEN: 0, BLOCKED_PIN_BASELINE: 0, UNVERIFIABLE_SUBJECTIVE: 0,
  };
  const latencies: number[] = [];
  const runs: InferenceResult[] = [];
  let completionTokens = 0, generationMs = 0, throughputSamples = 0;
  let promptTokens = 0, measuredCompletionTokens = 0, cachedTokens = 0;
  let promptSamples = 0, completionSamples = 0, cachedSamples = 0;
  let actualCost = 0, claudeBaselineCost = 0, pricedTraces = 0, costComplete = true, pricingFallback = false;
  let stage1Errors = 0, stage2Errors = 0, escalationsAttempted = 0;
  const byModel = new Map<string, { family: InferenceResult["modelFamily"]; count: number }>();
  let openWeight = 0, closedClaude = 0, closedOther = 0, unknown = 0;

  for (const entry of results) {
    statusCounts[entry.verdict.status] += 1;
    const stages = [entry.stage1, entry.stage2].filter((run): run is InferenceResult => run !== undefined);
    if (entry.escalated) escalationsAttempted += 1;
    if (entry.stage1Error) stage1Errors += 1;
    if (entry.stage2Error) stage2Errors += 1;
    if (stages.length) {
      let traceLatency = 0, latencyKnown = true;
      for (const run of stages) {
        runs.push(run);
        const latency = measured(run.metrics?.totalLatencyMs ?? run.metrics?.latencyMs);
        if (latency === null) latencyKnown = false; else traceLatency += latency;
        const completion = measured(run.metrics?.completionTokens);
        const ttft = measured(run.metrics?.ttftMs);
        const total = measured(run.metrics?.totalLatencyMs ?? run.metrics?.latencyMs);
        if (completion !== null && ttft !== null && total !== null && total - ttft > 0) {
          completionTokens += completion; generationMs += total - ttft; throughputSamples += 1;
        }
        const prompt = measured(run.metrics?.promptTokens);
        if (prompt !== null) { promptTokens += prompt; promptSamples += 1; }
        if (completion !== null) { measuredCompletionTokens += completion; completionSamples += 1; }
        const cached = measured(run.metrics?.cachedTokens);
        if (cached !== null) { cachedTokens += cached; cachedSamples += 1; }
        if (run.executionMode === "LIVE") {
          if (run.modelFamily === "open_weight") openWeight += 1;
          else if (run.modelFamily === "closed_claude") closedClaude += 1;
          else if (run.modelFamily === "closed_other") closedOther += 1;
          else unknown += 1;
          const label = run.servedModel ?? "(not returned)";
          const existing = byModel.get(label);
          byModel.set(label, { family: run.modelFamily, count: (existing?.count ?? 0) + 1 });
        }
      }
      if (latencyKnown) latencies.push(traceLatency);
    }
    const primaryBaseline = entry.stage1?.claudeBaselineEstimate;
    if (stages.length && stages.every(run => run.estimatedCost) && primaryBaseline && !entry.stage1Error && !entry.stage2Error) {
      actualCost += stages.reduce((sum, run) => sum + run.estimatedCost!.totalCostUsd, 0);
      claudeBaselineCost += primaryBaseline.totalCostUsd;
      pricedTraces += 1;
      if (stages.some(run => run.estimatedCost!.pricingFallback)) pricingFallback = true;
    } else if (stages.length || entry.stage1Error || entry.stage2Error) {
      costComplete = false;
    }
  }

  const pct = (count: number) => round((count / totalTraces) * 100, 2);
  const savings = claudeBaselineCost - actualCost;
  return {
    totalTraces,
    verifiableTraces: results.filter(entry => entry.verifiable).length,
    subjectiveTraces: results.filter(entry => !entry.verifiable).length,
    counts: {
      verifiedSafe: statusCounts.VERIFIED_SAFE, escalatedProven: statusCounts.ESCALATED_PROVEN,
      blocked: statusCounts.BLOCKED_PIN_BASELINE, unverifiable: statusCounts.UNVERIFIABLE_SUBJECTIVE,
    },
    percentages: {
      parityVerifiedSafe: pct(statusCounts.VERIFIED_SAFE), escalatedProven: pct(statusCounts.ESCALATED_PROVEN),
      blocked: pct(statusCounts.BLOCKED_PIN_BASELINE), unverifiable: pct(statusCounts.UNVERIFIABLE_SUBJECTIVE),
      certifiedSafeOrEscalated: pct(statusCounts.VERIFIED_SAFE + statusCounts.ESCALATED_PROVEN),
    },
    latency: {
      provenance: "MEASURED" as const,
      method: "Per-trace end-to-end sum of completed stage latencies; nearest-rank percentiles.",
      samples: latencies.length, p50Ms: percentile(latencies, 0.5), p95Ms: percentile(latencies, 0.95),
    },
    throughput: {
      provenance: "MEASURED" as const,
      method: "Sum of measured completion tokens divided by sum of measured generation seconds across all executed stages.",
      samples: throughputSamples, generationMs: round(generationMs, 3),
      outputTokensPerSec: throughputSamples && generationMs > 0 ? round(completionTokens / (generationMs / 1000), 3) : null,
    },
    measuredTokens: {
      provenance: "MEASURED" as const,
      promptTokens: promptSamples ? promptTokens : null, promptSamples,
      completionTokens: completionSamples ? measuredCompletionTokens : null, completionSamples,
      cachedTokens: cachedSamples ? cachedTokens : null, cachedSamples,
    },
    executedRuns: runs.length,
    servedModelMix: {
      provenance: "MEASURED" as const,
      totalRuns: openWeight + closedClaude + closedOther + unknown,
      openWeight, closedClaude, closedOther, unknown,
      byModel: [...byModel.entries()].map(([servedModel, value]) => ({ servedModel, family: value.family, count: value.count }))
        .sort((a, b) => a.servedModel.localeCompare(b.servedModel)),
    },
    cost: {
      provenance: "ESTIMATED" as const,
      currency: "USD" as const,
      method: "Measured token usage priced at dated public list rates. Not a provider invoice.",
      complete: costComplete && pricedTraces > 0,
      pricedTraces,
      pricingFallback,
      estimatedRunCostUsd: pricedTraces ? round(actualCost, 8) : null,
      estimatedAllClaudeBaselineCostUsd: pricedTraces ? round(claudeBaselineCost, 8) : null,
      estimatedSavingsVsClaudeUsd: pricedTraces ? round(savings, 8) : null,
      estimatedSavingsVsClaudePct: pricedTraces && claudeBaselineCost > 0 ? round((savings / claudeBaselineCost) * 100, 2) : null,
    },
    escalations: {
      attempted: escalationsAttempted,
      proven: statusCounts.ESCALATED_PROVEN,
      failedOrBlocked: escalationsAttempted - statusCounts.ESCALATED_PROVEN,
    },
    errors: { stage1Errors, stage2Errors },
  };
}

async function runConfiguration(
  id: ConfigId,
  label: string,
  traces: readonly TraceRecord[],
  datasetByTrace: ReadonlyMap<string, string>,
  run: () => Promise<ReplayResult>,
) {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const raw = await run();
  const completedAt = new Date().toISOString();
  if (raw.executionMode !== "LIVE") throw new Error(`${label} fell back to ${raw.executionMode}; refusing to publish a simulated benchmark.`);
  const results: BenchmarkTraceResult[] = raw.results.map(entry => {
    const trace = traces.find(candidate => candidate.id === entry.traceId);
    if (!trace) throw new Error(`Result ${entry.traceId} did not map to an input trace.`);
    return { ...entry, datasetId: datasetByTrace.get(entry.traceId) ?? "unknown", taskType: trace.taskType, verifiable: trace.verifiable };
  });
  const successfulRuns = results.filter(entry => entry.stage1 || entry.stage2).length;
  if (!successfulRuns) throw new Error(`${label} produced no successful live responses.`);
  return {
    id, label, mode: raw.mode, escalationEnabled: id === "hybrid", executionMode: raw.executionMode,
    startedAt, completedAt, orchestrationWallMs: round(performance.now() - started, 3),
    summary: summarizeConfiguration(results, traces.length),
    results,
  };
}

function markdownTable(payload: Awaited<ReturnType<typeof buildPayload>>) {
  const lines = [
    "| Configuration | Parity (VERIFIED_SAFE) | Escalated (proven) | Blocked | Unverifiable | p50 | p95 | tok/s | Served Open / Claude / Other / Unknown | Run cost (ESTIMATED) | 100%-Claude cost (ESTIMATED) | Savings |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const config of payload.configurations) {
    const s = config.summary;
    lines.push(`| ${config.label} | ${s.percentages.parityVerifiedSafe.toFixed(2)}% | ${s.percentages.escalatedProven.toFixed(2)}% | ${s.percentages.blocked.toFixed(2)}% | ${s.percentages.unverifiable.toFixed(2)}% | ${s.latency.p50Ms === null ? "—" : `${s.latency.p50Ms.toFixed(1)} ms`} | ${s.latency.p95Ms === null ? "—" : `${s.latency.p95Ms.toFixed(1)} ms`} | ${s.throughput.outputTokensPerSec === null ? "—" : s.throughput.outputTokensPerSec.toFixed(2)} | ${s.servedModelMix.openWeight} / ${s.servedModelMix.closedClaude} / ${s.servedModelMix.closedOther} / ${s.servedModelMix.unknown} | ${s.cost.estimatedRunCostUsd === null ? "—" : `$${s.cost.estimatedRunCostUsd.toFixed(6)}`} | ${s.cost.estimatedAllClaudeBaselineCostUsd === null ? "—" : `$${s.cost.estimatedAllClaudeBaselineCostUsd.toFixed(6)}`} | ${s.cost.estimatedSavingsVsClaudePct === null ? "—" : `${s.cost.estimatedSavingsVsClaudePct.toFixed(2)}%`} |`);
  }
  return lines.join("\n");
}

async function buildPayload() {
  const datasets = DATASETS.map(dataset => ({
    id: dataset.id, title: dataset.title, traceCount: dataset.traceCount, contentHash: dataset.contentHash, replayInputHash: dataset.replayInputHash,
  }));
  const traceEntries = DATASETS.flatMap(dataset => dataset.traces.map(trace => ({ trace, datasetId: dataset.id })));
  const traces = traceEntries.map(entry => entry.trace);
  const datasetByTrace = new Map(traceEntries.map(entry => [entry.trace.id, entry.datasetId]));
  const startedAt = new Date().toISOString();
  const common = { traces, openModel: FAST_MODEL, claudeModel: CLAUDE_MODEL, concurrency: CONCURRENCY };

  const openOnly = await runConfiguration("open_only", "Fireworks Ultra-Fast Open Only", traces, datasetByTrace,
    () => runParallelReplay({ ...common, mode: "open_with_claude_escalation", escalateFailures: false }));
  const hybrid = await runConfiguration("hybrid", "Hybrid Open + Claude Escalation", traces, datasetByTrace,
    () => runParallelReplay({ ...common, mode: "open_with_claude_escalation" }));
  const nexusAuto = await runConfiguration("nexus_auto", 'Nexus Auto (model: "auto")', traces, datasetByTrace,
    () => runParallelReplay({ traces, mode: "nexus_auto", concurrency: CONCURRENCY }));
  const completedAt = new Date().toISOString();
  return {
    schemaVersion: 1 as const,
    kind: "cutoverproof-live-benchmark" as const,
    executionMode: "LIVE" as const,
    startedAt, completedAt,
    environment: {
      endpoint: FIREWORKS_CHAT_COMPLETIONS_URL,
      node: process.version,
      platform: process.platform,
      concurrency: CONCURRENCY,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxRetries: DEFAULT_MAX_RETRIES,
      fireworksConfigured: true,
      anthropicHeaderConfigured: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
      fastModel: FAST_MODEL, claudeModel: CLAUDE_MODEL, autoModel: AUTO_MODEL,
    },
    datasets,
    referenceBaseline: {
      label: "100%-Claude reference baseline",
      model: CLAUDE_MODEL,
      parityBaseline: "Recorded Claude reference outputs and deterministic contracts in the synthetic trace suites.",
      costBaseline: "Each executed primary request's measured token counts priced at dated Claude Opus 5.5 reference rates; no separate baseline inference calls were made.",
      pricingProvenance: "ESTIMATED",
      pricingEffectiveDate: REFERENCE_PRICING_DATE,
      pricingAssumptions: REFERENCE_PRICING_METADATA.assumptions,
    },
    configurations: [openOnly, hybrid, nexusAuto],
  };
}

async function main() {
  if (!process.env.FIREWORKS_API_KEY?.trim()) {
    throw new Error("FIREWORKS_API_KEY is required for a live benchmark. Refusing to write simulated results.");
  }
  const payload = await buildPayload();
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  const secrets = [process.env.FIREWORKS_API_KEY, process.env.ANTHROPIC_API_KEY]
    .map(value => value?.trim()).filter((value): value is string => Boolean(value));
  if (secrets.some(secret => serialized.includes(secret))) throw new Error("Refusing to write benchmark output containing a configured credential.");
  await mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, serialized, "utf8");
  console.log(`# CutoverProof live benchmark\n\n- Completed (UTC): ${payload.completedAt}\n- Execution mode: ${payload.executionMode}\n- Traces per configuration: ${payload.datasets.reduce((sum, dataset) => sum + dataset.traceCount, 0)}\n- Latency and throughput: MEASURED. Costs: ESTIMATED from measured tokens and dated list prices.\n`);
  console.log(markdownTable(payload));
  console.log(`\nRaw measured output: ${path.relative(process.cwd(), OUTPUT_PATH)}`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Benchmark failed.");
  process.exitCode = 1;
});
