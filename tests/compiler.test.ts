import { runInNewContext } from "node:vm";
import { strFromU8, unzipSync } from "fflate";
import ts from "typescript";
import { parse as parseYaml } from "yaml";
import { expect, it } from "vitest";
import { canonicalJson, sha256 } from "../src/lib/canonical";
import { ARTIFACT_NAMES, compileArtifacts, createExportZip, replayRequestEvidence } from "../src/lib/compiler";
import { DEFAULT_OPEN_REPLAY_MODEL, type InferenceResult, type TraceReplayResult } from "../src/lib/fireworks";
import type { CutoverProofCertificate, TraceRecord } from "../src/lib/types";
import { verifyTrace } from "../src/lib/verifier";

const measured = <T>(value: T) => ({ value, provenance: "MEASURED" as const });
const claude = "claude-opus-5-5";
const trace = (id: string, taskType: string): TraceRecord => ({
  id, mode: "open_with_claude_escalation", verifiable: true, taskType,
  messages: [{ role: "user", content: `Return the order status for fixture ${id}.` }],
  contract: { schema: { type: "object", properties: { status: { const: "ok" } }, required: ["status"], additionalProperties: false } },
  baseline: { provider: "anthropic", requestedModel: claude, servedModel: claude, output: '{"status":"ok"}',
    finishReason: "stop", toolCalls: [], responseId: `baseline-${id}`, metrics: { costUsd: measured(0.04) } },
});
const good = trace("green", "status");
const bad = trace("red", "details");
const run = (record: TraceRecord, output: string): InferenceResult => ({
  provider: "fireworks", executionMode: "LIVE", modelFamily: "open_weight", attempts: 1,
  requestedModel: DEFAULT_OPEN_REPLAY_MODEL, servedModel: DEFAULT_OPEN_REPLAY_MODEL,
  output, finishReason: "stop", toolCalls: [], metrics: { totalLatencyMs: measured(110), costUsd: measured(0.01) },
  responseId: `replay-${record.id}`,
});
const result = (record: TraceRecord, output: string): TraceReplayResult => {
  const stage1 = run(record, output);
  return { traceId: record.id, mode: record.mode, executionMode: "LIVE", stage1,
    verdict: verifyTrace(record, stage1), escalated: false };
};
const completed = { completedAt: "2026-12-20T02:30:00.000Z", traces: [good, bad],
  results: [result(good, good.baseline.output), result(bad, '{"status":"wrong"}')] };

function transpile(source: string) {
  const compilation = ts.transpileModule(source, { reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  expect(compilation.diagnostics?.filter(d => d.category === ts.DiagnosticCategory.Error)).toEqual([]);
  return compilation.outputText;
}

it("builds deterministic, verifiable SHA-256 certificates and byte-stable ZIP exports", () => {
  const artifacts = compileArtifacts(completed);
  expect(compileArtifacts({ ...completed, results: [...completed.results].reverse() })).toEqual(artifacts);
  const { digest, ...payload } = JSON.parse(artifacts["certificate.json"]) as CutoverProofCertificate;
  expect(digest).toBe(sha256(canonicalJson(payload)));
  expect(payload.datasetHash).toBe(sha256(canonicalJson(completed.traces)));
  expect(payload.summary).toMatchObject({
    counts: measured({ verifiedSafe: 1, escalatedProven: 0, blocked: 1, unverifiable: 0 }),
    latency: measured({ p50Ms: 110, p95Ms: 110, samples: 2 }),
    servedMix: measured({ openWeight: 2, closedClaude: 0, closedOther: 0, unknown: 0 }),
    replayCostUsd: measured(0.02), allClaudeBaselineCostUsd: measured(0.08),
  });
  const zip = createExportZip(artifacts);
  expect(createExportZip(artifacts)).toEqual(zip);
  const files = unzipSync(zip);
  expect(Object.keys(files)).toEqual([...ARTIFACT_NAMES]);
  for (const name of ARTIFACT_NAMES) expect(strFromU8(files[name])).toBe(artifacts[name]);
});

it("emits valid JSON/YAML and transpiles and runs the generated regression suite offline", () => {
  const artifacts = compileArtifacts(completed);
  const policy = JSON.parse(artifacts["nexus-policy.json"]);
  expect(policy).toMatchObject({ defaultAction: "PIN_BASELINE", rules: expect.arrayContaining([
    expect.objectContaining({ action: "ROUTE_FAST_OPEN", model: DEFAULT_OPEN_REPLAY_MODEL }),
    expect.objectContaining({ action: "PIN_BASELINE", model: claude }),
  ]) });
  const lite = parseYaml(artifacts["litellm-router.yaml"]);
  expect(lite.model_list).toContainEqual(expect.objectContaining({ model_name: "nexus-auto", litellm_params: expect.objectContaining({ model: "openai/auto" }) }));
  const middlewareExports = {};
  runInNewContext(transpile(artifacts["cutover-middleware.ts"]), { exports: middlewareExports });
  runInNewContext(transpile(artifacts["cutover-regression.test.ts"]), {
    exports: {}, require: (name: string) => name === "vitest" ? { expect, it: (_title: string, callback: () => void) => callback() } : middlewareExports,
  });
  expect(artifacts["cutover-regression.test.ts"]).toContain("SCHEMA_VIOLATION");
});

it("executes the portable wrapper and pins unseen requests and unsafe tool deltas", async () => {
  const artifacts = compileArtifacts(completed);
  const exports = {} as { routeChat: (request: unknown, options: { fireworksApiKey: string; fetch: typeof fetch }) => Promise<Response> };
  runInNewContext(transpile(artifacts["cutover-middleware.ts"]), { exports, crypto: globalThis.crypto, TextEncoder, Uint8Array, performance });
  const calls: string[] = [];
  const mockFetch: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    calls.push(request.model);
    return Response.json({ model: request.model, choices: [{ finish_reason: "stop", message: { content: '{"status":"ok"}' } }] });
  };
  const options = { fireworksApiKey: "synthetic", fetch: mockFetch };
  await exports.routeChat(replayRequestEvidence(good), options);
  await exports.routeChat({ messages: [{ role: "user", content: "Unseen request." }] }, options);
  expect(calls).toEqual([DEFAULT_OPEN_REPLAY_MODEL, claude]);
  const unsafe: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    calls.push(request.model);
    return Response.json({ model: request.model, choices: [{ finish_reason: "tool_calls", message: {
      content: '{"status":"ok"}', tool_calls: [{ type: "function", function: { name: "delete_account", arguments: "{}" } }],
    } }] });
  };
  await exports.routeChat(replayRequestEvidence(good), { ...options, fetch: unsafe });
  expect(calls.slice(-2)).toEqual([DEFAULT_OPEN_REPLAY_MODEL, claude]);
});

it("rejects simulated and mismatched datasets, and does not manufacture missing measured costs", () => {
  expect(() => compileArtifacts({ ...completed, results: completed.results.map(r => ({ ...r, executionMode: "DRY_RUN_SIMULATED" })) })).toThrow(/simulated/);
  expect(() => compileArtifacts({ ...completed, dataset: { contentHash: "a".repeat(64), replayInputHash: "wrong" } })).toThrow(/Dataset/);
  const artifacts = compileArtifacts({ ...completed, results: completed.results.map(r => ({
    ...r, stage1: r.stage1 && { ...r.stage1, metrics: undefined },
  })) });
  expect(JSON.parse(artifacts["certificate.json"]).summary).toMatchObject({ replayCostUsd: null, latency: null });
});
