import type {
  ClusterFeatures, FailureCluster, JsonValue, RoutingAction, TraceRecord, VerificationVerdict,
} from "../types";
import { isJsonArray, isJsonObject, parseStrictJson } from "./json";

function valueDepth(value: JsonValue): number {
  if (!isJsonArray(value) && !isJsonObject(value)) return 0;
  return (isJsonArray(value) ? value : Object.values(value))
    .reduce<number>((depth, child) => Math.max(depth, 1 + valueDepth(child)), 1);
}

/** Syntactic structural depth, not a dereferenced schema expansion. */
function declaredDepth(schema: JsonValue): number {
  if (!isJsonObject(schema)) return 0;
  let depth = 0;
  for (const key of ["properties", "patternProperties", "$defs", "dependentSchemas"]) {
    const children = schema[key];
    if (!isJsonObject(children)) continue;
    const offset = key === "properties" || key === "patternProperties" ? 1 : 0;
    depth = Object.values(children).reduce<number>((max, child) => Math.max(max, offset + declaredDepth(child)), depth);
  }
  for (const key of ["items", "contains", "additionalProperties", "unevaluatedItems", "unevaluatedProperties"]) {
    if (Object.prototype.hasOwnProperty.call(schema, key)) depth = Math.max(depth, 1 + declaredDepth(schema[key]));
  }
  for (const key of ["prefixItems", "allOf", "anyOf", "oneOf"]) {
    const children = schema[key];
    const offset = key === "prefixItems" ? 1 : 0;
    if (isJsonArray(children)) {
      depth = children.reduce<number>((max, child) => Math.max(max, offset + declaredDepth(child)), depth);
    }
  }
  for (const key of ["not", "if", "then", "else"]) {
    if (Object.prototype.hasOwnProperty.call(schema, key)) depth = Math.max(depth, declaredDepth(schema[key]));
  }
  return depth;
}

export function clusterFeatures(trace: TraceRecord, verdict: VerificationVerdict): ClusterFeatures {
  const tokens = trace.baseline.metrics?.promptTokens;
  const promptTokenBucket = tokens?.provenance !== "MEASURED" || !Number.isSafeInteger(tokens.value) || tokens.value < 0
    ? "unknown" : tokens.value < 256 ? "<256" : tokens.value < 1024 ? "256–1023" : tokens.value < 4096 ? "1024–4095" : "4096+";
  let schemaNestingDepth = 0;
  if (trace.contract?.schema !== undefined) schemaNestingDepth = declaredDepth(trace.contract.schema);
  else if ((trace.contract?.outputFormat ?? "json") === "json") {
    try {
      schemaNestingDepth = valueDepth(parseStrictJson(trace.baseline.output));
    } catch {
      // Missing or invalid evidence must not be approximated.
    }
  }
  const failureTier = verdict.diffs.reduce<ClusterFeatures["failureTier"]>(
    (lowest, diff) => lowest === "none" || (typeof lowest === "number" && diff.tier < lowest) ? diff.tier : lowest,
    verdict.status === "UNVERIFIABLE_SUBJECTIVE" ? "subjective" : "none",
  );
  return { promptTokenBucket, toolCount: trace.baseline.toolCalls.length, schemaNestingDepth, taskType: trace.taskType, failureTier };
}

const routeOrder = ["ROUTE_FAST_OPEN", "ESCALATE_CLAUDE", "PIN_BASELINE", "HUMAN_REVIEW_ONLY"] as const;
const actions: Record<VerificationVerdict["status"], RoutingAction> = {
  VERIFIED_SAFE: "ROUTE_FAST_OPEN",
  ESCALATED_PROVEN: "ESCALATE_CLAUDE",
  BLOCKED_PIN_BASELINE: "PIN_BASELINE",
  UNVERIFIABLE_SUBJECTIVE: "HUMAN_REVIEW_ONLY",
};

/** Returns replay cohorts, not a deployable pre-inference matcher. */
export function clusterTraces(records: readonly { trace: TraceRecord; verdict: VerificationVerdict }[]): FailureCluster[] {
  const groups = new Map<string, FailureCluster>();
  for (const { trace, verdict } of records) {
    if (trace.id !== verdict.traceId) throw new Error("Trace and verdict IDs must match.");
    const features = clusterFeatures(trace, verdict);
    const fingerprint = JSON.stringify([
      features.promptTokenBucket, features.toolCount, features.schemaNestingDepth, features.taskType, features.failureTier,
    ]);
    const previous = groups.get(fingerprint);
    const action = actions[verdict.status];
    groups.set(fingerprint, {
      fingerprint,
      features,
      traceIds: [...new Set([...(previous?.traceIds ?? []), trace.id])].sort(),
      action: previous && routeOrder.indexOf(previous.action) > routeOrder.indexOf(action) ? previous.action : action,
      failureCodes: [...new Set([...(previous?.failureCodes ?? []), ...verdict.diffs.map((diff) => diff.code)])].sort(),
    });
  }
  return [...groups.keys()].sort().map((key) => groups.get(key)!);
}
