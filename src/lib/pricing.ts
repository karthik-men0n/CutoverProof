/**
 * Public reference rates, checked 2026-12-20. These are ESTIMATED list-price
 * calculations from measured token counts, not provider invoices.
 */

export type ModelFamily = "open_weight" | "closed_claude" | "closed_other" | "unknown";
export type PriceMatch = "exact" | "normalized" | "fallback";

export interface ReferencePriceTier {
  /** USD per 1,000,000 tokens. */
  readonly inputUsdPerMillion: number;
  readonly cachedInputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  /** Inclusive upper bound on total prompt tokens. Omitted means no upper bound. */
  readonly maxPromptTokens?: number;
  readonly label: string;
}

export interface ReferenceModelPrice {
  readonly modelId: string;
  readonly displayName: string;
  readonly family: Exclude<ModelFamily, "closed_other" | "unknown">;
  readonly contextWindow: number | null;
  readonly tiers: readonly ReferencePriceTier[];
  readonly effectiveDate: string;
  readonly sourceUrl: string;
  readonly sourceAssumptions: string;
}

export interface ReferencePricingMetadata {
  readonly effectiveDate: string;
  readonly currency: "USD";
  readonly unit: "per 1M tokens";
  readonly provenance: "ESTIMATED";
  readonly sources: readonly string[];
  readonly assumptions: readonly string[];
}

export const REFERENCE_PRICING_DATE = "2026-12-20";
export const FIREWORKS_PRICING_SOURCE = "https://docs.fireworks.ai/serverless/pricing";
export const CLAUDE_PRICING_SOURCE = "https://platform.claude.com/docs/en/about-claude/pricing";
export const DEFAULT_CLAUDE_BASELINE_MODEL = "claude-opus-5-5";

export const REFERENCE_PRICING_METADATA: ReferencePricingMetadata = {
  effectiveDate: REFERENCE_PRICING_DATE,
  currency: "USD",
  unit: "per 1M tokens",
  provenance: "ESTIMATED",
  sources: [FIREWORKS_PRICING_SOURCE, CLAUDE_PRICING_SOURCE],
  assumptions: [
    "Public list prices checked on the effective date; rates can change without notice.",
    "Fireworks figures use Standard serverless rates for the five requested base slugs and the separately listed public rates for Ultra-fast Preview variants returned by Nexus Auto. They exclude Priority, Spot, Flex, US-only, negotiated discounts, credits, and taxes.",
    "Claude figures are first-party Anthropic API Standard global rates. They exclude Batch and fast-mode discounts/premiums, the 1.1x US-only inference premium, cloud-marketplace pricing, negotiated discounts, credits, and taxes.",
    "Cached input uses the cache-read/hit rate, not cache-write rates. Claude Haiku 5.5 uses the published >100,000 total-prompt-token tier when applicable.",
    "Nexus may bill closed-model turns through a subscription or the connected provider account. These list-price estimates are not invoices.",
  ],
};

const FIREWORKS_STANDARD_ASSUMPTION =
  "USD per 1M tokens; Standard serverless public list rate checked 2026-12-20. Excludes mode premiums, discounts, credits, and taxes.";
const FIREWORKS_ULTRAFAST_ASSUMPTION =
  "USD per 1M tokens; public Ultra-fast Preview list rate checked 2026-12-20. Excludes discounts, credits, and taxes.";
const CLAUDE_STANDARD_ASSUMPTION =
  "USD per 1M tokens; first-party Claude API Standard global list rate checked 2026-12-20. Cached input is the cache-read rate. Excludes batch/fast-mode pricing, the US-only premium, discounts, credits, and taxes.";

export const OPEN_WEIGHT_REFERENCE_PRICING: readonly ReferenceModelPrice[] = [
  {
    modelId: "accounts/fireworks/models/nemotron-lightning-3p5-30b-a3b",
    displayName: "NVIDIA Nemotron 3.5 Lightning 30B A3B",
    family: "open_weight",
    contextWindow: 262_144,
    tiers: [{ inputUsdPerMillion: 0.05, cachedInputUsdPerMillion: 0.01, outputUsdPerMillion: 0.2, label: "Standard serverless" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: FIREWORKS_PRICING_SOURCE,
    sourceAssumptions: FIREWORKS_STANDARD_ASSUMPTION,
  },
  {
    modelId: "accounts/fireworks/models/glm-5p3-flash",
    displayName: "GLM 5.3 Flash",
    family: "open_weight",
    contextWindow: 1_048_576,
    tiers: [{ inputUsdPerMillion: 0.15, cachedInputUsdPerMillion: 0.03, outputUsdPerMillion: 0.5, label: "Standard serverless" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: FIREWORKS_PRICING_SOURCE,
    sourceAssumptions: FIREWORKS_STANDARD_ASSUMPTION,
  },
  {
    modelId: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
    displayName: "DeepSeek V4.1 Flash 1214",
    family: "open_weight",
    contextWindow: 1_048_576,
    tiers: [{ inputUsdPerMillion: 0.15, cachedInputUsdPerMillion: 0.003, outputUsdPerMillion: 0.6, label: "Standard serverless" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: FIREWORKS_PRICING_SOURCE,
    sourceAssumptions: FIREWORKS_STANDARD_ASSUMPTION,
  },
  {
    modelId: "accounts/fireworks/models/minimax-m4",
    displayName: "MiniMax M4",
    family: "open_weight",
    contextWindow: 1_048_576,
    tiers: [{ inputUsdPerMillion: 0.8, cachedInputUsdPerMillion: 0.05, outputUsdPerMillion: 3.1, label: "Standard serverless" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: FIREWORKS_PRICING_SOURCE,
    sourceAssumptions: FIREWORKS_STANDARD_ASSUMPTION,
  },
  {
    modelId: "accounts/fireworks/models/kimi-k3p1-pro",
    displayName: "Kimi K3.1 Pro",
    family: "open_weight",
    contextWindow: 1_048_576,
    tiers: [{ inputUsdPerMillion: 2, cachedInputUsdPerMillion: 0.2, outputUsdPerMillion: 10, label: "Standard serverless" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: FIREWORKS_PRICING_SOURCE,
    sourceAssumptions: FIREWORKS_STANDARD_ASSUMPTION,
  },
];

export const CLOSED_CLAUDE_REFERENCE_PRICING: readonly ReferenceModelPrice[] = [
  {
    modelId: "claude-fable-5-2",
    displayName: "Claude Fable 5.2",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 8, cachedInputUsdPerMillion: 0.2, outputUsdPerMillion: 40, label: "Standard global" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-fable-5-1",
    displayName: "Claude Fable 5.1",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 10, cachedInputUsdPerMillion: 0.25, outputUsdPerMillion: 50, label: "Standard global" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-fable-5",
    displayName: "Claude Fable 5",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 10, cachedInputUsdPerMillion: 1, outputUsdPerMillion: 50, label: "Standard global" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-mythos-5-2",
    displayName: "Claude Mythos 5.2",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 8, cachedInputUsdPerMillion: 0.2, outputUsdPerMillion: 40, label: "Standard global; limited availability" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-mythos-5-1",
    displayName: "Claude Mythos 5.1",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 10, cachedInputUsdPerMillion: 0.25, outputUsdPerMillion: 50, label: "Standard global; limited availability" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-mythos-5",
    displayName: "Claude Mythos 5",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 10, cachedInputUsdPerMillion: 1, outputUsdPerMillion: 50, label: "Standard global; limited availability" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-opus-5-5",
    displayName: "Claude Opus 5.5",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 4, cachedInputUsdPerMillion: 0.2, outputUsdPerMillion: 20, label: "Standard global" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  ...["claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-opus-4-5"].map(
    (modelId): ReferenceModelPrice => ({
      modelId,
      displayName: modelId.replace("claude-opus-", "Claude Opus ").replaceAll("-", "."),
      family: "closed_claude",
      contextWindow: null,
      tiers: [{ inputUsdPerMillion: 5, cachedInputUsdPerMillion: 0.5, outputUsdPerMillion: 25, label: "Standard global" }],
      effectiveDate: REFERENCE_PRICING_DATE,
      sourceUrl: CLAUDE_PRICING_SOURCE,
      sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
    }),
  ),
  {
    modelId: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 2, cachedInputUsdPerMillion: 0.1, outputUsdPerMillion: 10, label: "Standard global" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-sonnet-5",
    displayName: "Claude Sonnet 5",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 2, cachedInputUsdPerMillion: 0.2, outputUsdPerMillion: 10, label: "Standard global" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-sonnet-4-6",
    displayName: "Claude Sonnet 4.6",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 3, cachedInputUsdPerMillion: 0.3, outputUsdPerMillion: 15, label: "Standard global" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5",
    family: "closed_claude",
    contextWindow: null,
    tiers: [
      { inputUsdPerMillion: 0.1, cachedInputUsdPerMillion: 0.01, outputUsdPerMillion: 0.5, maxPromptTokens: 100_000, label: "Prompts up to 100,000 tokens" },
      { inputUsdPerMillion: 0.5, cachedInputUsdPerMillion: 0.05, outputUsdPerMillion: 2.5, label: "Prompts over 100,000 tokens" },
    ],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
  {
    modelId: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    family: "closed_claude",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 1, cachedInputUsdPerMillion: 0.1, outputUsdPerMillion: 5, label: "Standard global" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: CLAUDE_PRICING_SOURCE,
    sourceAssumptions: CLAUDE_STANDARD_ASSUMPTION,
  },
];

/**
 * Served slugs actually returned by Nexus Auto during the live benchmark,
 * plus their documented Standard / Ultra-fast public list rates.
 */
export const OPEN_WEIGHT_SERVED_VARIANT_PRICING: readonly ReferenceModelPrice[] = [
  {
    modelId: "accounts/fireworks/models/glm-5p3",
    displayName: "GLM 5.3",
    family: "open_weight",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 1.4, cachedInputUsdPerMillion: 0.26, outputUsdPerMillion: 4.4, label: "Standard serverless" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: FIREWORKS_PRICING_SOURCE,
    sourceAssumptions: FIREWORKS_STANDARD_ASSUMPTION,
  },
  {
    modelId: "accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast",
    displayName: "DeepSeek V4.1 Flash 1214 Ultra-fast (Preview)",
    family: "open_weight",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 0.375, cachedInputUsdPerMillion: 0.0075, outputUsdPerMillion: 1.5, label: "Ultra-fast (Preview)" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: FIREWORKS_PRICING_SOURCE,
    sourceAssumptions: FIREWORKS_ULTRAFAST_ASSUMPTION,
  },
  {
    modelId: "accounts/fireworks/routers/kimi-k3p1-pro-ultrafast",
    displayName: "Kimi K3.1 Pro Ultra-fast (Preview)",
    family: "open_weight",
    contextWindow: null,
    tiers: [{ inputUsdPerMillion: 5, cachedInputUsdPerMillion: 0.5, outputUsdPerMillion: 25, label: "Ultra-fast (Preview)" }],
    effectiveDate: REFERENCE_PRICING_DATE,
    sourceUrl: FIREWORKS_PRICING_SOURCE,
    sourceAssumptions: FIREWORKS_ULTRAFAST_ASSUMPTION,
  },
];

export const REFERENCE_PRICING: readonly ReferenceModelPrice[] = [
  ...OPEN_WEIGHT_REFERENCE_PRICING,
  ...OPEN_WEIGHT_SERVED_VARIANT_PRICING,
  ...CLOSED_CLAUDE_REFERENCE_PRICING,
];

/**
 * Conservative ceiling for an unrecognised served slug: the highest Standard
 * global Claude list rate in this table. Never presented as the slug's rate.
 */
export const UNKNOWN_MODEL_FALLBACK_RATES = {
  inputUsdPerMillion: 10,
  cachedInputUsdPerMillion: 1,
  outputUsdPerMillion: 50,
  label: "Conservative unknown-model ceiling (highest Standard list rate in this table)",
} as const;

const OPEN_WEIGHT_PREFIXES = [
  "glm-", "deepseek-", "kimi-", "minimax-", "nemotron-", "qwen", "llama", "mistral-", "mixtral-",
  "gemma-", "gpt-oss-", "phi-", "seed-oss-", "ernie-", "hunyuan-", "rune-",
] as const;

const CLOSED_OTHER_PREFIXES = [
  "gpt-", "chatgpt-", "gemini-", "grok-", "command-", "nova-", "sonar", "claude-",
] as const;

function lowerTrim(value: string): string {
  return value.trim().toLowerCase();
}

function basename(value: string): string {
  return value.split("/").filter(Boolean).at(-1) ?? "";
}

function claudeLookupId(value: string): string {
  let id = basename(lowerTrim(value));
  if (id.startsWith("anthropic.")) id = id.slice("anthropic.".length);
  id = id.replace(/-v\d+:\d+$/, "").replaceAll(".", "-");
  const snapshot = /^(claude-(?:opus|sonnet|haiku|fable|mythos)-\d+(?:-\d+)*?)-(\d{8})$/.exec(id);
  return snapshot?.[1] ?? id;
}

export function classifyModelFamily(servedModel: string): ModelFamily {
  const raw = lowerTrim(servedModel);
  if (!raw) return "unknown";
  const id = claudeLookupId(raw);
  if (id.startsWith("claude-")) return "closed_claude";
  if (raw.startsWith("accounts/fireworks/models/") || OPEN_WEIGHT_PREFIXES.some((prefix) => id.startsWith(prefix))) {
    return "open_weight";
  }
  if (/^o[134](?:-|$)/.test(id) || CLOSED_OTHER_PREFIXES.some((prefix) => id.startsWith(prefix))) return "closed_other";
  return "unknown";
}

interface MatchedPrice {
  readonly entry: ReferenceModelPrice | typeof UNKNOWN_MODEL_FALLBACK_RATES;
  readonly matchedBy: PriceMatch;
  readonly family: ModelFamily;
  readonly pricingModel: string;
}

function matchReferencePrice(servedModel: string): MatchedPrice {
  const raw = lowerTrim(servedModel);
  const family = classifyModelFamily(raw);
  const id = claudeLookupId(raw);
  for (const entry of REFERENCE_PRICING) {
    if (entry.family === "open_weight") {
      const short = basename(entry.modelId);
      if (raw === entry.modelId) return { entry, matchedBy: "exact", family, pricingModel: entry.modelId };
      if (id === short) return { entry, matchedBy: "normalized", family, pricingModel: entry.modelId };
    } else {
      if (raw === entry.modelId) return { entry, matchedBy: "exact", family, pricingModel: entry.modelId };
      if (id === entry.modelId) return { entry, matchedBy: "normalized", family, pricingModel: entry.modelId };
    }
  }
  return { entry: UNKNOWN_MODEL_FALLBACK_RATES, matchedBy: "fallback", family, pricingModel: "unknown-model-conservative-ceiling" };
}

export interface RunTokenUsage {
  /** Total prompt tokens, including any cached input tokens. */
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Subset of promptTokens reported as cache reads; omitted means unavailable. */
  readonly cachedTokens?: number;
}

export interface RunCost {
  readonly provenance: "ESTIMATED";
  readonly currency: "USD";
  readonly servedModel: string;
  readonly pricingModel: string;
  readonly family: ModelFamily;
  readonly pricingFallback: boolean;
  readonly matchedBy: PriceMatch;
  readonly effectiveDate: string;
  readonly sourceUrl: string;
  readonly pricingTier: string;
  readonly promptTokens: number;
  readonly cachedInputTokens: number;
  readonly uncachedInputTokens: number;
  readonly completionTokens: number;
  readonly ratesUsdPerMillionTokens: {
    readonly input: number;
    readonly cachedInput: number;
    readonly output: number;
  };
  readonly inputCostUsd: number;
  readonly cachedInputCostUsd: number;
  readonly outputCostUsd: number;
  readonly totalCostUsd: number;
  readonly assumptions: readonly string[];
}

function assertTokenCount(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative safe integer.`);
}

function roundUsd(value: number): number {
  return Math.round((value + Number.EPSILON) * 1e12) / 1e12;
}

function tierFor(entry: ReferenceModelPrice, promptTokens: number): ReferencePriceTier {
  return entry.tiers.find((tier) => tier.maxPromptTokens === undefined || promptTokens <= tier.maxPromptTokens) ?? entry.tiers.at(-1)!;
}

/** Matches the actual served slug and returns an explicitly ESTIMATED cost. */
export function calculateRunCost(servedModel: string, usage: RunTokenUsage): RunCost {
  assertTokenCount("promptTokens", usage.promptTokens);
  assertTokenCount("completionTokens", usage.completionTokens);
  const cachedTokens = usage.cachedTokens ?? 0;
  assertTokenCount("cachedTokens", cachedTokens);
  if (cachedTokens > usage.promptTokens) throw new RangeError("cachedTokens cannot exceed promptTokens.");

  const matched = matchReferencePrice(servedModel);
  const known = "modelId" in matched.entry;
  const tier: ReferencePriceTier = known
    ? tierFor(matched.entry, usage.promptTokens)
    : { ...matched.entry };
  const uncachedInputTokens = usage.promptTokens - cachedTokens;
  const inputCostUsd = roundUsd((uncachedInputTokens * tier.inputUsdPerMillion) / 1_000_000);
  const cachedInputCostUsd = roundUsd((cachedTokens * tier.cachedInputUsdPerMillion) / 1_000_000);
  const outputCostUsd = roundUsd((usage.completionTokens * tier.outputUsdPerMillion) / 1_000_000);
  const assumptions: string[] = [];
  if (!known) assumptions.push("Unknown served slug; priced at the conservative highest Standard list rate in this table.");
  if (usage.cachedTokens === undefined) assumptions.push("cachedTokens was absent; all prompt tokens were priced at the uncached input rate.");
  if (known && matched.entry.tiers.length > 1) assumptions.push("Rate tier selected using total promptTokens, including cached input.");

  return {
    provenance: "ESTIMATED",
    currency: "USD",
    servedModel,
    pricingModel: matched.pricingModel,
    family: matched.family,
    pricingFallback: matched.matchedBy === "fallback",
    matchedBy: matched.matchedBy,
    effectiveDate: known ? matched.entry.effectiveDate : REFERENCE_PRICING_DATE,
    sourceUrl: known ? matched.entry.sourceUrl : CLAUDE_PRICING_SOURCE,
    pricingTier: tier.label,
    promptTokens: usage.promptTokens,
    cachedInputTokens: cachedTokens,
    uncachedInputTokens,
    completionTokens: usage.completionTokens,
    ratesUsdPerMillionTokens: {
      input: tier.inputUsdPerMillion,
      cachedInput: tier.cachedInputUsdPerMillion,
      output: tier.outputUsdPerMillion,
    },
    inputCostUsd,
    cachedInputCostUsd,
    outputCostUsd,
    totalCostUsd: roundUsd(inputCostUsd + cachedInputCostUsd + outputCostUsd),
    assumptions,
  };
}

/** Reference cost if the same measured token counts had run on a Claude baseline. */
export function calculateClaudeBaselineCost(
  usage: RunTokenUsage,
  baselineModel = DEFAULT_CLAUDE_BASELINE_MODEL,
): RunCost {
  return calculateRunCost(baselineModel, usage);
}
