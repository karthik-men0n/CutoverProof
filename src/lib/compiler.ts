import { strToU8, zipSync } from "fflate";
import { canonicalJson, sha256 } from "./canonical";
import { MIDDLEWARE_SOURCE } from "./compiler-runtime";
import type { TraceReplayResult } from "./fireworks";
import { classifyModelFamily, DEFAULT_CLAUDE_BASELINE_MODEL } from "./pricing";
import type { CandidateRunResult, CutoverProofCertificate, RouterPolicy, RoutingAction, TraceRecord, VerificationVerdict } from "./types";
import { clusterFeatures, verifyTrace } from "./verifier";

export const VERIFIER_VERSION = "cutoverproof-deterministic-v1";
export const ARTIFACT_NAMES = ["certificate.json", "nexus-policy.json", "cutover-middleware.ts", "litellm-router.yaml", "cutover-regression.test.ts"] as const;
export type CutoverArtifacts = Readonly<Record<(typeof ARTIFACT_NAMES)[number], string>>;
export interface CompletedReplay {
  readonly traces: readonly TraceRecord[];
  readonly results: readonly TraceReplayResult[];
  /** Supply the original suite content digest, together with its normalized input digest. */
  readonly dataset?: { readonly contentHash: string; readonly replayInputHash: string };
  /** A caller-supplied run timestamp, not the compiler's wall clock. */
  readonly completedAt: string;
  readonly baselineModel?: string;
  readonly fastModel?: string;
  readonly claudeModel?: string;
}
const json = (value: unknown) => JSON.stringify(JSON.parse(canonicalJson(value)), null, 2) + "\n";
const measured = <T>(value: T) => ({ provenance: "MEASURED" as const, value });
const finite = (field: { provenance: string; value: number } | undefined) =>
  field?.provenance === "MEASURED" && Number.isFinite(field.value) && field.value >= 0 ? field.value : undefined;
const allCosts = (runs: readonly CandidateRunResult[]) => {
  const costs = runs.map(run => finite(run.metrics?.costUsd));
  if (!runs.length || !costs.every((cost): cost is number => cost !== undefined)) return null;
  const total = costs.reduce((a, b) => a + b, 0);
  return Number.isFinite(total) ? measured(total) : null;
};
const priority: Record<RoutingAction, number> = { ROUTE_FAST_OPEN: 0, ESCALATE_CLAUDE: 1, PIN_BASELINE: 2, HUMAN_REVIEW_ONLY: 3 };

/** Exact replay evidence; never promote a structurally similar but unseen prompt. */
export function replayRequestEvidence(trace: TraceRecord) {
  const schema = trace.contract?.schema;
  return {
    messages: trace.messages,
    ...(trace.tools?.length ? { tools: trace.tools } : {}),
    ...(typeof schema === "object" && (trace.contract?.outputFormat ?? "json") === "json"
      ? { response_format: { type: "json_schema", json_schema: { name: "cutoverproof_response", schema } } } : {}),
  };
}
function reference(trace: TraceRecord, servedModel?: string) {
  // SLA is checked against the candidate at runtime, not against recorded baseline latency.
  const baselineTrace = { ...trace, contract: trace.contract && { ...trace.contract, maxLatencyMs: undefined } };
  return {
    output: trace.baseline.output,
    tools: trace.baseline.toolCalls,
    format: trace.contract?.outputFormat ?? "json",
    eligible: verifyTrace(baselineTrace, trace.baseline).status === "VERIFIED_SAFE",
    maxLatencyMs: trace.contract?.maxLatencyMs,
    servedModel,
  };
}
const completion = (run: CandidateRunResult) => ({
  choices: [{ finish_reason: run.finishReason, message: { content: run.output, tool_calls: run.toolCalls.map(
    fn => ({ type: "function", function: fn }),
  ) } }],
});

function liteLlm(policy: RouterPolicy) {
  const model = (name: string, id: string) =>
    `  - model_name: ${name}\n    litellm_params:\n      model: ${JSON.stringify(`openai/${id}`)}\n      api_base: https://api.fireworks.ai/inference/v1\n      api_key: os.environ/FIREWORKS_API_KEY\n`;
  return "# Requires an account-level Anthropic Provider Key. Use middleware for parity gates.\nmodel_list:\n" +
    model("nexus-auto", "auto") + model("nexus-fast-open", policy.fastModel!) + model("nexus-claude", policy.claudeModel!) +
    model("nexus-baseline", policy.baselineModel!) +
    "router_settings:\n  fallbacks:\n    - nexus-fast-open: [nexus-claude, nexus-baseline]\n    - nexus-auto: [nexus-claude, nexus-baseline]\n    - nexus-claude: [nexus-baseline]\n";
}

export function compileArtifacts(run: CompletedReplay): CutoverArtifacts {
  if (!run.traces.length || run.traces.length !== run.results.length) throw new Error("A completed replay must cover every trace.");
  const issuedAt = new Date(run.completedAt).toISOString();
  const inputHash = sha256(canonicalJson(run.traces));
  if (run.dataset && (run.dataset.replayInputHash !== inputHash || !/^[a-f0-9]{64}$/.test(run.dataset.contentHash))) {
    throw new Error("Dataset hash does not match the replay input.");
  }
  const datasetHash = run.dataset?.contentHash ?? inputHash;
  const traces = new Map(run.traces.map(trace => [trace.id, trace]));
  if (traces.size !== run.traces.length) throw new Error("Trace IDs must be unique.");
  const seen = new Set<string>();
  const mode = run.results[0].mode;
  const recordedClaude = [...new Set(run.traces.map(trace => trace.baseline.requestedModel)
    .filter(model => classifyModelFamily(model) === "closed_claude"))];
  if (!run.baselineModel && recordedClaude.length > 1) throw new Error("Select a pinned baseline model for mixed Claude baselines.");
  const baselineModel = run.baselineModel ?? recordedClaude[0] ?? DEFAULT_CLAUDE_BASELINE_MODEL;
  const fastModel = run.fastModel ?? (mode === "open_with_claude_escalation" ? run.results.find(r => r.stage1)?.stage1?.requestedModel : undefined)
    ?? "accounts/fireworks/models/deepseek-v4p1-flash-1214";
  const claudeModel = run.claudeModel ?? run.results.find(r => r.stage2)?.stage2?.requestedModel ?? DEFAULT_CLAUDE_BASELINE_MODEL;
  if (classifyModelFamily(baselineModel) !== "closed_claude" || classifyModelFamily(claudeModel) !== "closed_claude" ||
      !/^accounts\/fireworks\/(?:models|routers)\/[a-z0-9-]+$/.test(fastModel)) throw new Error("Invalid policy targets.");

  const verdicts: VerificationVerdict[] = [];
  const allRuns: CandidateRunResult[] = [];
  const baselines: CandidateRunResult[] = [];
  const latencies: number[] = [];
  const counts = { verifiedSafe: 0, escalatedProven: 0, blocked: 0, unverifiable: 0 };
  const mix = { openWeight: 0, closedClaude: 0, closedOther: 0, unknown: 0 };
  const rules = new Map<string, { fingerprint: string; match: RouterPolicy["rules"][number]["match"]; action: RoutingAction; model: string; requestHashes: string[] }>();
  const references: Record<string, ReturnType<typeof reference>> = {};
  const fixtures: unknown[] = [];
  for (const result of [...run.results].sort((a, b) => a.traceId < b.traceId ? -1 : a.traceId > b.traceId ? 1 : 0)) {
    const original = traces.get(result.traceId);
    if (!original || seen.has(result.traceId) || result.mode !== mode || result.executionMode !== "LIVE" ||
        [result.stage1, result.stage2].some(stage => stage && stage.executionMode !== "LIVE")) throw new Error("Invalid or simulated replay result.");
    seen.add(result.traceId);
    const trace = { ...original, mode };
    baselines.push(trace.baseline);
    const verdict = result.stage1 || !trace.verifiable
      ? verifyTrace(trace, result.stage1 ?? trace.baseline, result.stage2)
      : { traceId: trace.id, status: "BLOCKED_PIN_BASELINE" as const, diffs: [], reasons: ["No primary replay response."] };
    verdicts.push(verdict);
    for (const stage of [result.stage1, result.stage2]) {
      if (!stage) continue;
      allRuns.push(stage);
      const family = classifyModelFamily(stage.servedModel ?? "");
      mix[family === "open_weight" ? "openWeight" : family === "closed_claude" ? "closedClaude" :
        family === "closed_other" ? "closedOther" : "unknown"]++;
      const latency = finite(stage.metrics?.totalLatencyMs ?? stage.metrics?.latencyMs);
      if (latency !== undefined) latencies.push(latency);
    }
    const selected = verdict.status === "ESCALATED_PROVEN" ? result.stage2 : result.stage1;
    let action: RoutingAction;
    if (verdict.status === "VERIFIED_SAFE") { counts.verifiedSafe++; action = "ROUTE_FAST_OPEN"; }
    else if (verdict.status === "ESCALATED_PROVEN") { counts.escalatedProven++; action = "ESCALATE_CLAUDE"; }
    else if (verdict.status === "UNVERIFIABLE_SUBJECTIVE") { counts.unverifiable++; action = "HUMAN_REVIEW_ONLY"; }
    else { counts.blocked++; action = "PIN_BASELINE"; }
    const expectedModel = action === "ESCALATE_CLAUDE" ? claudeModel : mode === "nexus_auto" ? "auto" : fastModel;
    const guard = reference(trace, selected?.servedModel);
    if (priority[action] < priority.PIN_BASELINE && (!guard.eligible || !selected?.servedModel || selected.requestedModel !== expectedModel ||
        (action === "ESCALATE_CLAUDE" && classifyModelFamily(selected.servedModel) !== "closed_claude"))) {
      action = "PIN_BASELINE";
    }
    const { toolCount, schemaNestingDepth, taskType } = clusterFeatures(trace, verdict);
    const evidence = replayRequestEvidence(trace);
    const match = { toolCount: trace.tools?.length ?? toolCount, schemaNestingDepth, taskType };
    const fingerprint = sha256(canonicalJson({ ...match, roles: trace.messages.map(m => m.role), tools: trace.tools?.map(t => t.function.name) ?? [] }));
    const requestHash = sha256(canonicalJson(evidence));
    const group = rules.get(fingerprint);
    const chosen = group && priority[group.action] > priority[action] ? group.action : action;
    rules.set(fingerprint, { fingerprint, match, action: chosen,
      model: chosen === "ROUTE_FAST_OPEN" ? expectedModel : chosen === "ESCALATE_CLAUDE" ? claudeModel : baselineModel,
      requestHashes: [...new Set([...(group?.requestHashes ?? []), requestHash])].sort() });
    references[requestHash] = requestHash in references ? { ...guard, eligible: false } : guard;
    for (const [stage, candidate, diffs] of [
      ["primary", result.stage1, verdict.diffs],
      ["escalation", result.stage2, verdict.escalationDiffs],
    ] as const) {
      if (candidate && diffs?.length) fixtures.push({
        name: `${trace.id} (${stage})`, request: evidence, reference: guard, response: completion(candidate),
        latencyMs: finite(candidate.metrics?.totalLatencyMs ?? candidate.metrics?.latencyMs),
        codes: diffs.map(diff => diff.code), diffs,
      });
    }
  }
  const policy: RouterPolicy = { version: 1, mode, defaultAction: "PIN_BASELINE", baselineModel, fastModel, claudeModel,
    rules: [...rules.values()].sort((a, b) => a.fingerprint < b.fingerprint ? -1 : 1) };
  latencies.sort((a, b) => a - b);
  const percentile = (fraction: number) => latencies[Math.ceil(latencies.length * fraction) - 1];
  const payload: Omit<CutoverProofCertificate, "digest"> = {
    version: 1, algorithm: "SHA-256", issuedAt, datasetHash, verifierVersion: VERIFIER_VERSION, policy, verdicts,
    summary: {
      counts: measured(counts), latency: latencies.length ? measured({ p50Ms: percentile(.5), p95Ms: percentile(.95), samples: latencies.length }) : null,
      servedMix: allRuns.length ? measured(mix) : null,
      replayCostUsd: run.results.some(result => result.stage1Error || result.stage2Error) ? null : allCosts(allRuns),
      allClaudeBaselineCostUsd: baselines.every(b => b.provider === "anthropic" && b.requestedModel === baselineModel)
        ? allCosts(baselines) : null,
    },
  };
  const artifacts: CutoverArtifacts = {
    "certificate.json": json({ ...payload, digest: sha256(canonicalJson(payload)) }),
    "nexus-policy.json": json(policy),
    "cutover-middleware.ts": `type PolicyShape = { baselineModel: string; rules: { action: string; model: string; requestHashes: string[] }[] };\nconst policy = ${json(policy).trim()} as unknown as PolicyShape;\n` +
      "const references: Record<string, { output: string; tools: { name: string; arguments: string }[]; format: string; eligible: boolean; servedModel?: string; maxLatencyMs?: number }> = " +
      json(Object.fromEntries(Object.entries(references).filter(([key]) => policy.rules.some(rule =>
        priority[rule.action] < priority.PIN_BASELINE && rule.requestHashes.includes(key))))).trim() + ";\n" + MIDDLEWARE_SOURCE,
    "litellm-router.yaml": liteLlm(policy),
    "cutover-regression.test.ts": `import { expect, it } from "vitest";\nimport { acceptsReplay } from "./cutover-middleware";\n` +
      `const counterexamples = ${json(fixtures).trim()} as const;\n` +
      `it("rejects recorded replay failures", () => {\n  const cases: readonly { name: string; reference: Parameters<typeof acceptsReplay>[0]; response: unknown; latencyMs?: number; codes: readonly string[] }[] = counterexamples;\n  for (const c of cases) expect(acceptsReplay(c.reference, c.response, c.latencyMs), c.name + ": " + c.codes.join(", ")).toBe(false);\n});\n`,
  };
  const secrets = [process.env.FIREWORKS_API_KEY, process.env.ANTHROPIC_API_KEY].filter((key): key is string => !!key?.trim());
  if (Object.values(artifacts).some(value => secrets.some(key => value.includes(key.trim())) ||
      /\b(?:sk-ant-[a-z0-9_-]{12,}|fw_[a-z0-9_-]{16,})\b/i.test(value))) throw new Error("Possible provider secret in export. Remove it before compiling.");
  return artifacts;
}

export function createExportZip(artifacts: CutoverArtifacts): Uint8Array {
  return zipSync(Object.fromEntries(ARTIFACT_NAMES.map(name => [
    name, [strToU8(artifacts[name]), { mtime: new Date(2000, 0, 1) }],
  ])));
}
