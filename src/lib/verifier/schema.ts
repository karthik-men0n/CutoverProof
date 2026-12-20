import Ajv2020 from "ajv/dist/2020";
import type { CandidateRunResult, JsonValue, TraceRecord, VerificationDiff } from "../types";
import { isJsonArray, isJsonObject, parseStrictJson, pointer } from "./json";

const ajv = new Ajv2020({ strict: true, ownProperties: true, addUsedSchema: false });
const completeReasons = new Set(["stop", "tool_calls", "end_turn", "tool_use", "stop_sequence"]);
const has = (object: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(object, key);
const shape = (value: JsonValue) => value === null ? "null" : isJsonArray(value) ? "array" : typeof value;

export function verifySchema(trace: TraceRecord, candidate: CandidateRunResult) {
  const diffs: VerificationDiff[] = [];
  const add = (code: VerificationDiff["code"], message: string, path = "") =>
    diffs.push({ tier: 1, code, path, message });
  const contract = trace.contract;
  const format = contract?.outputFormat ?? "json";
  let output: JsonValue | undefined;

  if (candidate.finishReason === "length" || candidate.finishReason === "max_tokens") {
    add("TRUNCATED_OUTPUT", "Provider reported truncation.");
  } else if (!completeReasons.has(candidate.finishReason ?? "")) {
    add("INCOMPLETE_OUTPUT", "Provider did not report a completed response.");
  }
  if (!completeReasons.has(trace.baseline.finishReason ?? "")) {
    add("INVALID_BASELINE", "Baseline did not complete.");
  }

  if (contract?.maxLatencyMs !== undefined) {
    const latency = candidate.metrics?.totalLatencyMs ?? candidate.metrics?.latencyMs;
    if (!Number.isFinite(contract.maxLatencyMs) || contract.maxLatencyMs < 0) {
      add("INVALID_CONTRACT", "Latency SLA must be finite and nonnegative.");
    } else if (latency?.provenance !== "MEASURED" || !Number.isFinite(latency.value) || latency.value < 0) {
      add("LATENCY_UNMEASURED", "Latency SLA requires a valid measured value.");
    } else if (latency.value > contract.maxLatencyMs) {
      add("LATENCY_SLA_EXCEEDED", "Measured latency exceeds the configured SLA.");
    }
  }

  if (format !== "json") {
    if (contract?.schema !== undefined || contract?.numericInvariants?.length) {
      add("INVALID_CONTRACT", "Schema and numeric invariants require JSON output.");
    }
    if (format === "tool_calls") {
      if (!trace.baseline.toolCalls.length || trace.baseline.output.trim() !== "") {
        add("INVALID_BASELINE", "Tool-only baseline must contain calls and no text.");
      }
      if (candidate.output.trim() !== "") add("TEXT_MISMATCH", "Tool-only output contains text.");
    } else if (format === "exact_text") {
      if (!trace.baseline.output.trim()) add("INVALID_BASELINE", "Exact-text baseline is empty.");
      if (candidate.output !== trace.baseline.output) add("TEXT_MISMATCH", "Text differs from the baseline.");
      output = candidate.output;
    } else {
      add("INVALID_CONTRACT", "Unsupported output format.");
    }
    return { diffs, output };
  }

  let baseline: JsonValue | undefined;
  try {
    baseline = parseStrictJson(trace.baseline.output);
  } catch {
    add("INVALID_BASELINE", "Baseline is not a single strict JSON document.");
  }
  try {
    output = parseStrictJson(candidate.output);
  } catch {
    add("INVALID_JSON", "Candidate is not a single strict JSON document.");
  }

  function compare(expected: JsonValue, actual: JsonValue, path: string) {
    if (shape(expected) !== shape(actual)) {
      add("TYPE_MISMATCH", "JSON type or nullability differs from the baseline.", path);
    } else if (isJsonObject(expected) && isJsonObject(actual)) {
      for (const key of Object.keys(expected).sort()) {
        const child = pointer(path, key);
        if (!has(actual, key)) add("MISSING_KEY", "Baseline key is missing.", child);
        else compare(expected[key], actual[key], child);
      }
      for (const key of Object.keys(actual).sort()) {
        if (!has(expected, key)) add("EXTRA_KEY", "Key is absent from the baseline.", pointer(path, key));
      }
    } else if (isJsonArray(expected) && isJsonArray(actual)) {
      // Without an explicit schema there is no evidence for unobserved array positions.
      if (contract?.schema === undefined && expected.length !== actual.length) {
        add("ARRAY_LENGTH_MISMATCH", "Array length differs without an explicit schema.", path);
      }
      for (let i = 0; i < Math.min(expected.length, actual.length); i++) {
        compare(expected[i], actual[i], pointer(path, i));
      }
    }
  }
  if (baseline !== undefined && output !== undefined) compare(baseline, output, "");

  if (contract?.schema !== undefined) {
    try {
      const validate = ajv.compile(contract.schema);
      if (baseline !== undefined && !validate(baseline)) {
        add("INVALID_BASELINE", "Baseline violates its declared JSON Schema.");
      }
      if (output !== undefined && !validate(output)) {
        for (const error of validate.errors ?? []) {
          add("SCHEMA_VIOLATION", `JSON Schema check failed: ${error.keyword}.`, error.instancePath);
        }
      }
    } catch {
      add("INVALID_CONTRACT", "JSON Schema could not be compiled or evaluated.");
    }
  }

  for (const rule of contract?.numericInvariants ?? []) {
    if ((rule.path !== "" && !/^(?:\/(?:[^/~]|~[01])*)+$/.test(rule.path)) ||
        [rule.min, rule.max, rule.equals].some((n) => n !== undefined && !Number.isFinite(n)) ||
        (rule.min !== undefined && rule.max !== undefined && rule.min > rule.max) ||
        (rule.min === undefined && rule.max === undefined && rule.equals === undefined && !rule.integer)) {
      add("INVALID_CONTRACT", "Invalid numeric invariant.", rule.path);
      continue;
    }
    const passes = (root: JsonValue): boolean => {
      let node: JsonValue | undefined = root;
      for (const part of rule.path.split("/").slice(1)) {
        const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
        node = isJsonObject(node) && has(node, key) ? node[key]
          : isJsonArray(node) && /^(0|[1-9]\d*)$/.test(key) ? node[Number(key)] : undefined;
      }
      return typeof node === "number" &&
        (rule.equals === undefined || node === rule.equals) &&
        (rule.min === undefined || node >= rule.min) &&
        (rule.max === undefined || node <= rule.max) &&
        (!rule.integer || Number.isInteger(node));
    };
    if (baseline !== undefined && !passes(baseline)) {
      add("INVALID_BASELINE", "Baseline violates a numeric invariant.", rule.path);
    }
    if (output !== undefined && !passes(output)) {
      add("NUMERIC_INVARIANT_FAILED", "Candidate violates a numeric invariant.", rule.path);
    }
  }
  return { diffs, output };
}
