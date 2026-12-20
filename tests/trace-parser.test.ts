import { describe, expect, it } from "vitest";
import { DATASETS } from "../src/lib/datasets";
import { canonicalJson, sha256 } from "../src/lib/canonical";
import { parseTraceFile } from "../src/lib/trace-parser";
import { verifyTrace } from "../src/lib/verifier";

const messages = [{ role: "user", content: "Return JSON for ORD-42." }];
const native = {
  id: "native", taskType: "extract", verifiable: true, messages, baselineModel: "claude-opus-5-5",
  baselineOutput: '{"order":"ORD-42"}', baselineLatencyMs: null, baselineCostUsd: null, baselineFinishReason: "stop",
};
const completion = {
  id: "response-id", model: "claude-opus-5-5",
  choices: [{ finish_reason: "stop", message: { content: native.baselineOutput } }],
  usage: { prompt_tokens: 30, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 2 } },
};

describe("trace import", () => {
  it("imports native, OpenAI, Langfuse, and Helicone JSONL without discarding valid neighboring rows", () => {
    const openai = { id: "openai", request: { model: "auto", messages }, response: completion };
    const langfuse = { id: "langfuse", type: "GENERATION", input: { messages }, output: completion, model: "claude-opus-5-5" };
    const helicone = { request_id: "helicone", request_body: JSON.stringify({ model: "auto", messages }),
      response_body: JSON.stringify(completion), latency: 120 };
    const result = parseTraceFile([JSON.stringify(native), '{"missing":', JSON.stringify(openai), "", JSON.stringify(langfuse),
      JSON.stringify(helicone), JSON.stringify(native), JSON.stringify({ ...native, id: "bad", messages: [] })].join("\n"));
    expect(result.traces.map(trace => trace.id)).toEqual(["native", "openai", "langfuse", "helicone"]);
    expect(result.errors.map(error => error.line)).toEqual([2, 7, 8]);
    expect(result.traces[0].baseline.metrics?.costUsd).toBeUndefined();
    expect(result.traces[1].baseline).toMatchObject({ servedModel: completion.model, requestedModel: "auto",
      metrics: { cachedTokens: { provenance: "MEASURED", value: 2 } } });
    expect(result.traces[1].verifiable).toBe(false);
    expect(result.traces[3].baseline.metrics?.totalLatencyMs?.value).toBe(120);
  });

  it("reports physical row locations in a JSON envelope", () => {
    const data = `{\n"data": [\n${JSON.stringify(native)},\n{"id":"wrong"}\n]\n}`;
    const result = parseTraceFile(data, "trace.JSON");
    expect(result.traces.map(entry => entry.id)).toEqual(["native"]);
    expect(result.errors[0].line).toBe(4);
  });

  it("rejects duplicate JSON keys and malformed JSON documents", () => {
    expect(parseTraceFile('{"id":"a","id":"b"}').errors[0]).toEqual({ line: 1, message: "Invalid JSON trace row." });
    expect(parseTraceFile("[\n{}", "trace.json").errors[0].line).toBe(2);
  });

  it("accepts explicitly measured native metrics without treating bare numbers as measurements", () => {
    const parsed = parseTraceFile(JSON.stringify({ ...native, baselineLatencyMs: { provenance: "MEASURED", value: 100 }, baselineCostUsd: 1 }));
    expect(parsed.traces[0].baseline.metrics?.latencyMs).toEqual({ provenance: "MEASURED", value: 100 });
    expect(parsed.traces[0].baseline.metrics?.costUsd).toBeUndefined();
  });
});

describe("synthetic datasets", () => {
  it("loads all 60 references and checks every verifiable baseline against its own contract", () => {
    expect(DATASETS.map(s => s.traceCount)).toEqual([25, 20, 15]);
    const traces = DATASETS.flatMap(s => s.traces);
    expect(new Set(traces.map(trace => trace.id)).size).toBe(60);
    expect(traces.filter(trace => !trace.verifiable)).toHaveLength(3);
    for (const suite of DATASETS) {
      expect(suite.contentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(suite.replayInputHash).toBe(sha256(canonicalJson(suite.traces)));
      for (const trace of suite.traces) {
        const verdict = verifyTrace(trace, trace.baseline);
        expect(verdict, trace.id).toMatchObject({
          status: trace.verifiable ? "VERIFIED_SAFE" : "UNVERIFIABLE_SUBJECTIVE", diffs: [],
        });
        expect(trace.baseline.metrics?.latencyMs).toBeUndefined();
      }
    }
  });
});
