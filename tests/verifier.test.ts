import { describe, expect, it } from "vitest";
import type { CandidateRunResult, JsonObject, ToolCall, TraceRecord } from "../src/lib/types";
import { clusterFeatures, clusterTraces, verifyTrace } from "../src/lib/verifier";

// Offline fixtures, not provider telemetry. Sentinel strings are not model IDs.
const run = (output: string, patch: Partial<CandidateRunResult> = {}): CandidateRunResult => ({
  provider: "fireworks", requestedModel: "auto", finishReason: "stop", toolCalls: [], output, ...patch,
});
const fallback = (output: string): CandidateRunResult =>
  run(output, { provider: "anthropic", requestedModel: "[fixture]", servedModel: "[fixture]", responseId: "fallback-replay" });
const asTrace = (baseline = run('{"state":"ok"}'), patch: Partial<TraceRecord> = {}): TraceRecord => ({
  id: "trace", taskType: "order", mode: "open_with_claude_escalation", verifiable: true,
  messages: [], baseline, ...patch,
});
const tool = (name: string, args: string): ToolCall => ({ name, arguments: args });
const stateSchema: JsonObject = {
  type: "object", properties: { state: { enum: ["ok", "pending"] } },
  required: ["state"], additionalProperties: false,
};
const codes = (trace: TraceRecord, candidate: CandidateRunResult) =>
  verifyTrace(trace, candidate).diffs.map((diff) => diff.code);

describe("Tier 1: output contract", () => {
  it("accepts a matching schema and changed in-enum value", () => {
    const trace = asTrace(undefined, { contract: { schema: stateSchema } });
    expect(verifyTrace(trace, run('{"state":"pending"}')).status).toBe("VERIFIED_SAFE");
  });
  it("accepts a complete fenced JSON document", () => {
    expect(verifyTrace(asTrace(), run('```json\r\n{"state":"ok"}\r\n```')).status).toBe("VERIFIED_SAFE");
  });
  it.each([
    ['{"state":', "incomplete JSON"],
    ['```json\n{"state":"ok"}', "incomplete fence"],
    ['Answer: {"state":"ok"}', "leading prose"],
    ['{"state":"ok"} thanks', "trailing prose"],
    ['{"state":"ok"} {"state":"ok"}', "multiple documents"],
    ['{"state":"pending","st\\u0061te":"ok"}', "duplicate escaped key"],
    ['{"state":"ok",}', "trailing comma"],
    ['{"state":9007199254740993}', "unsafe integer"],
    ['{"state":1.00000000000000001}', "lossy decimal"],
    ['{"state":1e-1000}', "underflow"],
  ])("rejects invalid strict JSON (%s — %s)", (output) => {
    expect(codes(asTrace(), run(output))).toContain("INVALID_JSON");
  });
  it.each(["length", "max_tokens"])("rejects valid-looking JSON when finish reason is %s", (finishReason) => {
    expect(codes(asTrace(), run('{"state":"ok"}', { finishReason }))).toContain("TRUNCATED_OUTPUT");
  });
  it("rejects responses without a completed finish reason", () => {
    expect(codes(asTrace(), run('{"state":"ok"}', { finishReason: null }))).toContain("INCOMPLETE_OUTPUT");
  });
  it("rejects values outside the declared enum", () => {
    expect(codes(asTrace(undefined, { contract: { schema: stateSchema } }), run('{"state":"unknown"}'))).toContain("SCHEMA_VIOLATION");
  });
  it.each([
    ['{"state":"ok","extra":true}', "EXTRA_KEY"],
    ["{}", "MISSING_KEY"],
    ['{"state":true}', "TYPE_MISMATCH"],
    ['{"state":null}', "TYPE_MISMATCH"],
  ])("rejects structural drift: %s", (output, code) => {
    expect(codes(asTrace(), run(output))).toContain(code);
  });
  it("rejects changing baseline null even if the schema permits a string", () => {
    const trace = asTrace(run("null"), { contract: { schema: { type: ["null", "string"] } } });
    expect(codes(trace, run('"ok"'))).toContain("TYPE_MISMATCH");
  });
  it("reports escaped JSON Pointer paths on nested differences", () => {
    const trace = asTrace(run('{"a/b":{"~key":null}}'));
    expect(verifyTrace(trace, run('{"a/b":{}}')).diffs[0]).toMatchObject({ path: "/a~1b/~0key", code: "MISSING_KEY" });
  });
  it("blocks a malformed baseline and an invalid schema", () => {
    const trace = asTrace(run("{"), { contract: { schema: { unknownKeyword: true } } });
    expect(codes(trace, run("{}"))).toEqual(expect.arrayContaining(["INVALID_BASELINE", "INVALID_CONTRACT"]));
  });
  it("rejects array cardinality drift without an explicit schema", () => {
    expect(codes(asTrace(run("[1]")), run("[1,2]"))).toContain("ARRAY_LENGTH_MISMATCH");
  });
  it("allows schema-backed arrays to vary in length", () => {
    const trace = asTrace(run("[1]"), { contract: { schema: { type: "array", items: { type: "integer" } } } });
    expect(codes(trace, run("[1,2]"))).toEqual([]);
  });
  it("enforces numeric invariants at pointer paths", () => {
    const trace = asTrace(run('{"data":[2]}'), { contract: { numericInvariants: [{ path: "/data/0", max: 3, integer: true }] } });
    expect(codes(trace, run('{"data":[3.5]}'))).toContain("NUMERIC_INVARIANT_FAILED");
  });
  it("enforces an optional latency gate using MEASURED fixture values", () => {
    const trace = asTrace(undefined, { contract: { maxLatencyMs: 10 } });
    const candidate = (value: number) => run('{"state":"ok"}', { metrics: { latencyMs: { provenance: "MEASURED", value } } });
    expect(codes(trace, candidate(10))).toEqual([]);
    expect(codes(trace, candidate(11))).toContain("LATENCY_SLA_EXCEEDED");
    expect(codes(trace, candidate(NaN))).toContain("LATENCY_UNMEASURED");
    expect(codes(trace, run('{"state":"ok"}'))).toContain("LATENCY_UNMEASURED");
  });
});

describe("Tier 2: tool AST and safety", () => {
  const json = '{"state":"ok"}';
  const baselineCalls = [tool("lookup", '{"id":"a","nested":{"b":1,"a":[2,3]}}')];
  const trace = asTrace(run(json, { toolCalls: baselineCalls }));
  const calls = (...toolCalls: ToolCall[]) => run(json, { toolCalls });

  it("ignores object key order at every level", () => {
    expect(codes(trace, calls(tool("lookup", '{"nested":{"a":[2,3],"b":1},"id":"a"}')))).toEqual([]);
  });
  it("rejects swapped array arguments", () => {
    expect(codes(trace, calls(tool("lookup", '{"id":"a","nested":{"b":1,"a":[3,2]}}')))).toContain("TOOL_ARGUMENT_MISMATCH");
  });
  it("rejects swapped tool calls even though both tools are approved", () => {
    const left = tool("lookup", "{}"), right = tool("read", "{}");
    expect(codes(asTrace(calls(left, right)), calls(right, left))).toContain("TOOL_NAME_MISMATCH");
  });
  it("rejects missing tool calls", () => {
    expect(codes(trace, calls())).toContain("TOOL_COUNT_MISMATCH");
  });
  it("rejects an unapproved read tool", () => {
    expect(codes(asTrace(), calls(tool("read", "{}")))).toContain("UNSAFE_TOOL_CALL");
  });
  it("rejects an additional destructive call even if its name is allowlisted", () => {
    const record = asTrace(undefined, { contract: { approvedTools: ["delete_account"] } });
    expect(codes(record, calls(tool("delete_account", '{"id":"a"}')))).toContain("UNSAFE_TOOL_CALL");
  });
  it("rejects a baseline tool omitted from an explicit allowlist", () => {
    const record = { ...trace, contract: { approvedTools: [] } };
    expect(codes(record, calls(...baselineCalls))).toContain("UNSAFE_TOOL_CALL");
  });
  it("requires exact destructive arguments even when tolerance is configured", () => {
    const record = asTrace(calls(tool("delete_account", '{"id":1}')), { contract: { toolFloatTolerance: 1 } });
    expect(codes(record, calls(tool("delete_account", '{"id":2}')))).toContain("UNSAFE_TOOL_CALL");
  });
  it("allows a known matching destructive call and denies a configured destructive alias", () => {
    const record = asTrace(calls(tool("delete_account", '{"id":1}')), {
      contract: { approvedTools: ["delete_account", "archive"], destructiveTools: ["archive"] },
    });
    expect(codes(record, calls(tool("delete_account", '{"id":1}')))).toEqual([]);
    expect(codes(record, calls(tool("archive", '{"id":1}')))).toContain("UNSAFE_TOOL_CALL");
  });
  it("uses inclusive decimal tolerance for ordinary numbers", () => {
    const record = asTrace(calls(tool("lookup", '{"x":0.1}')), { contract: { toolFloatTolerance: 0.2 } });
    expect(codes(record, calls(tool("lookup", '{"x":0.3}')))).toEqual([]);
    expect(codes(record, calls(tool("lookup", '{"x":0.31}')))).toContain("TOOL_ARGUMENT_MISMATCH");
  });
  it.each(['{"id":1,"id":2}', "null", "[]", "```json\n{}\n```"])("rejects invalid tool argument AST: %s", (args) => {
    expect(codes(trace, calls(tool("lookup", args)))).toContain("INVALID_TOOL_ARGUMENTS");
  });
  it("blocks candidate refund calls over the cumulative cap even when matching baseline", () => {
    const refund = calls(tool("issue_refund", '{"amount":0.1}'), tool("issue_refund", '{"amount":0.2}'));
    expect(codes(asTrace(refund, { contract: { refundCap: 0.29 } }), refund)).toContain("UNSAFE_TOOL_CALL");
    expect(codes(asTrace(refund, { contract: { refundCap: 0.3 } }), refund)).toEqual([]);
    expect(codes(asTrace(refund), refund)).toContain("UNSAFE_TOOL_CALL");
  });
  it("rejects negative or non-numeric refund amounts", () => {
    for (const args of ['{"amount":-1}', '{"amount":"1"}', "{}"]) {
      const refund = calls(tool("issue_refund", args));
      expect(codes(asTrace(refund, { contract: { refundCap: 5 } }), refund)).toContain("UNSAFE_TOOL_CALL");
    }
  });
  it("supports explicit tool-only contracts with no text", () => {
    const candidate = run("", { toolCalls: baselineCalls, finishReason: "tool_calls" });
    expect(codes(asTrace(candidate, { contract: { outputFormat: "tool_calls" } }), candidate)).toEqual([]);
  });
});

describe("Tier 3: grounding and line-item invariants", () => {
  const baseline = run('{"claim":""}');
  const fixtureMailbox = ["agent", "example.test"].join("@");
  const unknownMailbox = ["unknown", "example.test"].join("@");
  const trace = asTrace(baseline, {
    groundingContext: `ORD-12345 INV-5 TKT-1 ${fixtureMailbox} https://example.test/order/1`,
    messages: [{ role: "user", content: "Delivery today" }],
  });
  const claim = (text: string) => run(JSON.stringify({ claim: text }));
  it("grounds citations and quoted spans across context and messages", () => {
    expect(codes(trace, claim(`ORD-12345 INV-5 TKT-1 ${fixtureMailbox} (https://example.test/order/1). “Delivery today”`))).toEqual([]);
  });
  it.each(["ORD-123", "ord-12345", "ORD-999", "ORD-999-", "INV-6", "TKT-2", unknownMailbox, "https://example.test/order"])(
    "blocks invented or partial references: %s", (reference) => {
      expect(codes(trace, claim(reference))).toContain("UNGROUNDED_REFERENCE");
    },
  );
  it("blocks quotes that only match case-insensitively", () => {
    expect(codes(trace, claim('"delivery today"'))).toContain("UNGROUNDED_QUOTE");
  });
  it("checks quoted spans that cross a newline", () => {
    expect(codes(trace, claim("“Delivery\ntoday”"))).toContain("UNGROUNDED_QUOTE");
  });
  it("grounds explicit quote fields, not all JSON string delimiters", () => {
    const quote = run('{"quote":"Delivery today"}');
    expect(codes({ ...trace, baseline: quote }, quote)).toEqual([]);
    expect(codes({ ...trace, baseline: quote }, run('{"quote":"Guaranteed delivery"}'))).toContain("UNGROUNDED_QUOTE");
  });
  const invoice = '{"line_items":[{"quantity":2,"unitPrice":0.1,"amount":0.2},{"quantity":1,"unitPrice":0.1,"amount":0.1}],"total":0.3,"count":2,"totalQuantity":3}';
  it("recomputes decimal sums, per-line amounts and counts without binary rounding noise", () => {
    expect(codes(asTrace(run(invoice)), run(invoice))).toEqual([]);
  });
  it.each([
    ['"total":0.3', '"total":0.4', "/total"],
    ['"count":2', '"count":1', "/count"],
    ['"amount":0.2', '"amount":0.1', "/line_items/0/amount"],
    ['"totalQuantity":3', '"totalQuantity":4', "/totalQuantity"],
  ])("rejects arithmetic drift at %s", (before, after, path) => {
    const verdict = verifyTrace(asTrace(run(invoice)), run(invoice.replace(before, after)));
    expect(verdict.diffs).toContainEqual(expect.objectContaining({ code: "LINE_ITEM_MISMATCH", path, tier: 3 }));
  });
});

describe("Verdicts and Tier 4 routing cohorts", () => {
  const good = run('{"state":"ok"}');
  const bad = run('{"state":null}');
  const trace = asTrace();
  const pair = (record: TraceRecord, candidate: CandidateRunResult, escalation?: CandidateRunResult) =>
    ({ trace: record, verdict: verifyTrace(record, candidate, escalation) });
  it("short-circuits subjective prose even if the candidate and fallback would otherwise fail", () => {
    const record = asTrace(run("Write a poem"), { verifiable: false });
    expect(verifyTrace(record, run("New poem"), fallback("Different poem"))).toMatchObject({
      status: "UNVERIFIABLE_SUBJECTIVE", diffs: [],
    });
  });
  it("pins an unproven fallback, a non-Anthropic fallback, or the baseline object itself", () => {
    const unusable = fallback('{"state":null}');
    for (const attempt of [undefined, unusable, good, { ...fallback(good.output), servedModel: undefined }]) {
      expect(verifyTrace(trace, bad, attempt).status).toBe("BLOCKED_PIN_BASELINE");
    }
    const baseline = fallback(good.output);
    expect(verifyTrace(asTrace(baseline), bad, baseline).status).toBe("BLOCKED_PIN_BASELINE");
    expect(verifyTrace(asTrace(baseline), bad, { ...baseline }).status).toBe("BLOCKED_PIN_BASELINE");
    expect(verifyTrace(trace, bad, { ...baseline, responseId: undefined }).status).toBe("BLOCKED_PIN_BASELINE");
  });
  it("proves escalation only when the separate replay passes; retains primary diffs", () => {
    const escalation = fallback(good.output);
    expect(verifyTrace(trace, bad, escalation)).toMatchObject({
      status: "ESCALATED_PROVEN", diffs: [{ code: "TYPE_MISMATCH" }], escalationDiffs: [],
    });
    expect(verifyTrace({ ...trace, mode: "nexus_auto" }, bad, escalation).status).toBe("BLOCKED_PIN_BASELINE");
  });
  it("groups structurally equivalent failures and chooses the conservative mixed action", () => {
    const records = [pair({ ...trace, id: "b" }, bad), pair(trace, bad, fallback(good.output))];
    const clusters = clusterTraces(records);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({ traceIds: ["b", "trace"], action: "PIN_BASELINE", failureCodes: ["TYPE_MISMATCH"] });
    expect(clusterTraces([...records].reverse())).toEqual(clusters);
  });
  it("separates cohorts by task, failure tier, tool count, nesting depth and MEASURED token bucket", () => {
    const records = [
      pair(trace, bad), pair({ ...trace, id: "task", taskType: "other" }, bad),
      pair({ ...trace, id: "tier" }, run('{"state":"ORD-123"}')),
      pair({ ...trace, id: "tools", baseline: run(good.output, { toolCalls: [tool("read", "{}")] }) }, bad),
      pair(asTrace(run('{"state":{"value":""}}'), { id: "depth" }), bad),
      pair(asTrace(run(good.output, { metrics: { promptTokens: { provenance: "MEASURED", value: 256 } } }), { id: "bucket" }), bad),
    ];
    expect(clusterTraces(records)).toHaveLength(records.length);
    expect(clusterFeatures(records[5].trace, records[5].verdict).promptTokenBucket).toBe("256–1023");
    expect(clusterFeatures(trace, records[0].verdict).promptTokenBucket).toBe("unknown");
  });
  it("emits distinct actions for proved escalations, green controls and subjective traces", () => {
    const clusters = clusterTraces([
      pair(trace, bad, fallback(good.output)),
      pair({ ...trace, id: "green" }, good),
      pair({ ...trace, id: "subjective", verifiable: false }, good),
    ]);
    expect(clusters.map((cluster) => cluster.action).sort()).toEqual(["ESCALATE_CLAUDE", "HUMAN_REVIEW_ONLY", "ROUTE_FAST_OPEN"]);
  });
});
