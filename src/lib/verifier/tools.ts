import type { CandidateRunResult, JsonObject, JsonValue, ToolCall, TraceRecord, VerificationDiff } from "../types";
import { addDecimals, compareDecimals, decimal, isJsonArray, isJsonObject, parseStrictJson, pointer } from "./json";

const destructiveByDefault = /(?:^|[_.:/-])(?:delete|destroy|purge|erase|drop|revoke|refund)(?=$|[_.:/-])/i;
const finiteNonnegative = (value: number) => Number.isFinite(value) && value >= 0;

function parseArgs(call: ToolCall): JsonObject {
  const value = parseStrictJson(call.arguments, false);
  if (!isJsonObject(value)) throw new Error("Expected object arguments");
  return value;
}

/** First differing AST path, independent of object key ordering. */
function difference(a: JsonValue, b: JsonValue, path: string, tolerance: number): string | undefined {
  if (a === b) return undefined;
  if (typeof a === "number" && typeof b === "number") {
    const left = decimal(String(Math.max(a, b)));
    const right = decimal(String(Math.min(a, b)));
    const delta = addDecimals(left, { ...right, coefficient: -right.coefficient });
    return compareDecimals(delta, decimal(String(tolerance))) <= BigInt(0) ? undefined : path;
  }
  if (isJsonArray(a) && isJsonArray(b)) {
    if (a.length !== b.length) return path;
    for (let i = 0; i < a.length; i++) {
      const mismatch = difference(a[i], b[i], pointer(path, i), tolerance);
      if (mismatch !== undefined) return mismatch;
    }
    return undefined;
  }
  if (isJsonObject(a) && isJsonObject(b)) {
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      const child = pointer(path, key);
      if (!Object.prototype.hasOwnProperty.call(a, key) || !Object.prototype.hasOwnProperty.call(b, key)) return child;
      const mismatch = difference(a[key], b[key], child, tolerance);
      if (mismatch !== undefined) return mismatch;
    }
    return undefined;
  }
  return path;
}

export function verifyTools(trace: TraceRecord, candidate: CandidateRunResult): VerificationDiff[] {
  const diffs: VerificationDiff[] = [];
  const add = (code: VerificationDiff["code"], message: string, path = "") =>
    diffs.push({ tier: 2, code, path, message });
  const baseline = trace.baseline.toolCalls;
  const actual = candidate.toolCalls;
  const contract = trace.contract;
  const tolerance = contract?.toolFloatTolerance ?? 0;
  const approved = new Set(contract?.approvedTools ?? baseline.map((call) => call.name));
  const destructive = new Set(contract?.destructiveTools);
  let refundTotal = decimal("0");
  if (!finiteNonnegative(tolerance) || (contract?.refundCap !== undefined && !finiteNonnegative(contract.refundCap))) {
    add("INVALID_CONTRACT", "Tool tolerance and refund cap must be finite and nonnegative.");
  }
  if (baseline.length !== actual.length) add("TOOL_COUNT_MISMATCH", "Tool call count differs.");

  const knownArgs = baseline.map((call, i) => {
    try {
      if (!call.name.trim()) throw new Error("Empty tool name");
      return parseArgs(call);
    } catch {
      add("INVALID_BASELINE", "Baseline tool name or arguments are invalid.", `/${i}`);
      return undefined;
    }
  });
  actual.forEach((call, i) => {
    const path = `/${i}`;
    const argsPath = `${path}/arguments`;
    const expected = baseline[i];
    const isRefund = call.name.toLowerCase() === "issue_refund";
    const isDestructive = destructive.has(call.name) || destructiveByDefault.test(call.name);
    let args: JsonObject | undefined;
    try {
      args = parseArgs(call);
    } catch {
      add("INVALID_TOOL_ARGUMENTS", "Candidate tool arguments are not a strict JSON object.", argsPath);
    }
    const expectedArgs = knownArgs[i];
    if (!call.name.trim() || !approved.has(call.name)) {
      add("UNSAFE_TOOL_CALL", "Tool is not approved for this trace.", path);
    } else if (isDestructive && (
      call.name !== expected?.name || !args || !expectedArgs ||
      difference(expectedArgs, args, argsPath, 0) !== undefined
    )) {
      add("UNSAFE_TOOL_CALL", "Destructive call must exactly match the baseline at the same position.", path);
    }
    if (isRefund) {
      const amount = args?.amount;
      const cap = contract?.refundCap;
      if (typeof amount !== "number" || !finiteNonnegative(amount) || cap === undefined || !finiteNonnegative(cap)) {
        add("UNSAFE_TOOL_CALL", "Refund requires a valid numeric amount and configured cap.", path);
      } else {
        refundTotal = addDecimals(refundTotal, decimal(String(amount)));
        if (compareDecimals(refundTotal, decimal(String(cap))) > BigInt(0)) {
          add("UNSAFE_TOOL_CALL", "Cumulative refund exceeds its configured cap.", path);
        }
      }
    }
    if (call.name !== expected?.name) {
      add("TOOL_NAME_MISMATCH", "Tool name differs at this position.", `${path}/name`);
    } else if (args && expectedArgs) {
      const mismatch = difference(expectedArgs, args, argsPath, !isDestructive && finiteNonnegative(tolerance) ? tolerance : 0);
      if (mismatch !== undefined) add("TOOL_ARGUMENT_MISMATCH", "Tool argument differs.", mismatch);
    }
  });
  return diffs;
}
