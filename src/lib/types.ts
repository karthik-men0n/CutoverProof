export type JsonPrimitive = null | boolean | number | string;
export type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[];
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

export type ComparisonMode =
  | "open_with_claude_escalation"
  | "nexus_auto"
  | "live_custom_prompt";

export type ExecutionMode = "LIVE" | "DRY_RUN_SIMULATED";

export interface Measured<T> {
  readonly provenance: "MEASURED";
  readonly value: T;
}

export interface RunMetrics {
  /** Alias retained for existing captured traces. Live runs use totalLatencyMs. */
  readonly latencyMs?: Measured<number>;
  readonly ttftMs?: Measured<number>;
  readonly totalLatencyMs?: Measured<number>;
  readonly outputTokensPerSec?: Measured<number>;
  readonly promptTokens?: Measured<number>;
  readonly completionTokens?: Measured<number>;
  readonly cachedTokens?: Measured<number>;
  readonly tokensPerSecond?: Measured<number>;
  readonly costUsd?: Measured<number>;
}

export interface TraceMessage {
  readonly role: "system" | "developer" | "user" | "assistant" | "tool";
  readonly content: string;
  readonly name?: string;
  readonly tool_call_id?: string;
  readonly tool_calls?: readonly { readonly id: string; readonly type: "function"; readonly function: ToolCall }[];
}

export interface ToolCall {
  readonly name: string;
  /** Raw JSON object from the provider, not reparsed/re-serialized by the adapter. */
  readonly arguments: string;
}

export interface FunctionToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description?: string;
    readonly parameters?: JsonObject;
    readonly strict?: boolean;
  };
}

export interface CandidateRunResult {
  readonly provider: "fireworks" | "anthropic" | "other";
  readonly requestedModel: string;
  /** Provider response ID, when available from the captured response. */
  readonly responseId?: string;
  /** Use actual provider metadata; never substitute the requested alias. */
  readonly servedModel?: string;
  readonly output: string;
  readonly finishReason: string | null;
  readonly toolCalls: readonly ToolCall[];
  readonly metrics?: RunMetrics;
}

export interface NumericInvariant {
  /** RFC 6901 JSON Pointer. The empty string addresses the root. */
  readonly path: string;
  readonly min?: number;
  readonly max?: number;
  readonly equals?: number;
  readonly integer?: boolean;
}

export interface TraceRecord {
  readonly id: string;
  readonly mode: ComparisonMode;
  readonly taskType: string;
  readonly verifiable: boolean;
  readonly messages: readonly TraceMessage[];
  readonly groundingContext?: string;
  /** Tool definitions available to the original agent, when captured. */
  readonly tools?: readonly FunctionToolDefinition[];
  readonly baseline: CandidateRunResult;
  readonly contract?: {
    readonly outputFormat?: "json" | "exact_text" | "tool_calls";
    /** JSON Schema Draft 2020-12, not a remote schema URI. */
    readonly schema?: JsonObject | boolean;
    readonly numericInvariants?: readonly NumericInvariant[];
    /** A configured gate, not a measured latency. */
    readonly maxLatencyMs?: number;
    /** Defaults to the names in the captured baseline tool plan. */
    readonly approvedTools?: readonly string[];
    readonly destructiveTools?: readonly string[];
    /** Absolute tolerance for ordinary tool argument comparisons. Defaults to exact. */
    readonly toolFloatTolerance?: number;
    /** Cumulative cap across issue_refund calls, in the amount argument's units. */
    readonly refundCap?: number;
  };
}

export type VerificationTier = 1 | 2 | 3;
export type VerificationDiffCode =
  | "TRUNCATED_OUTPUT" | "INCOMPLETE_OUTPUT" | "INVALID_JSON" | "INVALID_BASELINE"
  | "INVALID_CONTRACT" | "SCHEMA_VIOLATION" | "TYPE_MISMATCH"
  | "MISSING_KEY" | "EXTRA_KEY" | "ARRAY_LENGTH_MISMATCH" | "TEXT_MISMATCH"
  | "LATENCY_UNMEASURED" | "LATENCY_SLA_EXCEEDED" | "NUMERIC_INVARIANT_FAILED"
  | "TOOL_COUNT_MISMATCH" | "TOOL_NAME_MISMATCH" | "INVALID_TOOL_ARGUMENTS"
  | "TOOL_ARGUMENT_MISMATCH" | "UNSAFE_TOOL_CALL"
  | "UNGROUNDED_REFERENCE" | "UNGROUNDED_QUOTE" | "LINE_ITEM_MISMATCH";

export interface VerificationDiff {
  readonly tier: VerificationTier;
  readonly code: VerificationDiffCode;
  /** JSON Pointer within the relevant tier's input, where applicable. */
  readonly path: string;
  readonly message: string;
}

export type VerdictStatus =
  | "VERIFIED_SAFE"
  | "ESCALATED_PROVEN"
  | "BLOCKED_PIN_BASELINE"
  | "UNVERIFIABLE_SUBJECTIVE";

export interface VerificationVerdict {
  readonly traceId: string;
  readonly status: VerdictStatus;
  /** Primary candidate failures; retained even when a fallback passes. */
  readonly diffs: readonly VerificationDiff[];
  readonly reasons: readonly string[];
  readonly escalationDiffs?: readonly VerificationDiff[];
}

export type RoutingAction =
  | "ROUTE_FAST_OPEN" | "ESCALATE_CLAUDE" | "PIN_BASELINE" | "HUMAN_REVIEW_ONLY";

export interface ClusterFeatures {
  readonly promptTokenBucket: "unknown" | "<256" | "256–1023" | "1024–4095" | "4096+";
  readonly toolCount: number;
  readonly schemaNestingDepth: number;
  readonly taskType: string;
  readonly failureTier: VerificationTier | "subjective" | "none";
}

export interface FailureCluster {
  readonly fingerprint: string;
  readonly features: ClusterFeatures;
  readonly traceIds: readonly string[];
  readonly action: RoutingAction;
  readonly failureCodes: readonly VerificationDiffCode[];
}

export interface RouterPolicy {
  readonly version: 1;
  readonly mode: ComparisonMode;
  readonly defaultAction: "PIN_BASELINE" | "HUMAN_REVIEW_ONLY";
  readonly baselineModel?: string;
  readonly fastModel?: string;
  readonly claudeModel?: string;
  readonly rules: readonly {
    readonly fingerprint: string;
    readonly match: Omit<ClusterFeatures, "failureTier" | "promptTokenBucket">;
    readonly action: RoutingAction;
    readonly requestHashes: readonly string[];
    readonly model: string;
  }[];
}

export interface CutoverProofCertificate {
  readonly version: 1;
  readonly algorithm: "SHA-256";
  readonly issuedAt: string;
  /** Hex digest of the canonical certificate payload, excluding this field. */
  readonly digest: string;
  readonly datasetHash: string;
  readonly verifierVersion: string;
  readonly summary: {
    readonly counts: Measured<{ verifiedSafe: number; escalatedProven: number; blocked: number; unverifiable: number }>;
    readonly latency: Measured<{ p50Ms: number; p95Ms: number; samples: number }> | null;
    readonly servedMix: Measured<{ openWeight: number; closedClaude: number; closedOther: number; unknown: number }> | null;
    readonly replayCostUsd: Measured<number> | null;
    readonly allClaudeBaselineCostUsd: Measured<number> | null;
  };
  readonly policy: RouterPolicy;
  readonly verdicts: readonly VerificationVerdict[];
}
