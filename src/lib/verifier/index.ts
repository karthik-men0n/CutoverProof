import type { CandidateRunResult, TraceRecord, VerificationDiff, VerificationVerdict } from "../types";
import { verifyGrounding } from "./grounding";
import { verifySchema } from "./schema";
import { verifyTools } from "./tools";

function check(trace: TraceRecord, run: CandidateRunResult): VerificationDiff[] {
  const { diffs, output } = verifySchema(trace, run);
  return [...diffs, ...verifyTools(trace, run), ...verifyGrounding(trace, output)];
}

export function verifyTrace(
  trace: TraceRecord,
  candidate: CandidateRunResult,
  /** A separately captured Claude replay of this trace, not the recorded baseline. */
  escalation?: CandidateRunResult,
): VerificationVerdict {
  const traceId = trace.id;
  if (trace.verifiable !== true) {
    return { traceId, status: "UNVERIFIABLE_SUBJECTIVE", diffs: [], reasons: ["Trace has no deterministic contract."] };
  }

  const diffs = check(trace, candidate);
  if (!diffs.length) {
    return { traceId, status: "VERIFIED_SAFE", diffs, reasons: ["All deterministic checks passed."] };
  }
  const reasons = [...new Set(diffs.map((diff) => diff.message))];
  if (trace.mode !== "open_with_claude_escalation" || !escalation ||
      escalation === trace.baseline || escalation === candidate ||
      !escalation.responseId?.trim() || escalation.responseId === trace.baseline.responseId ||
      escalation.responseId === candidate.responseId ||
      escalation.provider !== "anthropic" || !escalation.servedModel?.trim()) {
    return { traceId, status: "BLOCKED_PIN_BASELINE", diffs, reasons };
  }
  const escalationDiffs = check(trace, escalation);
  return {
    traceId,
    status: escalationDiffs.length ? "BLOCKED_PIN_BASELINE" : "ESCALATED_PROVEN",
    diffs,
    escalationDiffs,
    reasons: [...reasons, escalationDiffs.length ? "Claude replay also failed." : "Claude replay passed all deterministic checks."],
  };
}

export { clusterTraces, clusterFeatures } from "./cluster";
