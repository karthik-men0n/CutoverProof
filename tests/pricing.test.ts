import { describe, expect, it } from "vitest";
import {
  calculateClaudeBaselineCost,
  calculateRunCost,
  classifyModelFamily,
  CLAUDE_PRICING_SOURCE,
  CLOSED_CLAUDE_REFERENCE_PRICING,
  DEFAULT_CLAUDE_BASELINE_MODEL,
  FIREWORKS_PRICING_SOURCE,
  OPEN_WEIGHT_REFERENCE_PRICING,
  OPEN_WEIGHT_SERVED_VARIANT_PRICING,
  REFERENCE_PRICING_DATE,
  REFERENCE_PRICING_METADATA,
  UNKNOWN_MODEL_FALLBACK_RATES,
} from "../src/lib/pricing";

// Reference-rate assertions use exact decimal expectations, not measured telemetry.
describe("reference pricing table", () => {
  it("matches the five requested open-weight serverless input/output rates and context windows", () => {
    const rows = new Map(OPEN_WEIGHT_REFERENCE_PRICING.map((entry) => [entry.modelId, entry]));
    expect(rows.get("accounts/fireworks/models/nemotron-lightning-3p5-30b-a3b")).toMatchObject({
      contextWindow: 262_144,
      tiers: [{ inputUsdPerMillion: 0.05, cachedInputUsdPerMillion: 0.01, outputUsdPerMillion: 0.2 }],
    });
    expect(rows.get("accounts/fireworks/models/glm-5p3-flash")).toMatchObject({
      contextWindow: 1_048_576,
      tiers: [{ inputUsdPerMillion: 0.15, cachedInputUsdPerMillion: 0.03, outputUsdPerMillion: 0.5 }],
    });
    expect(rows.get("accounts/fireworks/models/deepseek-v4p1-flash-1214")).toMatchObject({
      contextWindow: 1_048_576,
      tiers: [{ inputUsdPerMillion: 0.15, cachedInputUsdPerMillion: 0.003, outputUsdPerMillion: 0.6 }],
    });
    expect(rows.get("accounts/fireworks/models/minimax-m4")).toMatchObject({
      contextWindow: 1_048_576,
      tiers: [{ inputUsdPerMillion: 0.8, cachedInputUsdPerMillion: 0.05, outputUsdPerMillion: 3.1 }],
    });
    expect(rows.get("accounts/fireworks/models/kimi-k3p1-pro")).toMatchObject({
      contextWindow: 1_048_576,
      tiers: [{ inputUsdPerMillion: 2, cachedInputUsdPerMillion: 0.2, outputUsdPerMillion: 10 }],
    });
  });

  it("tags every entry with the reference date and a documented source assumption", () => {
    for (const entry of [...OPEN_WEIGHT_REFERENCE_PRICING, ...CLOSED_CLAUDE_REFERENCE_PRICING]) {
      expect(entry.effectiveDate).toBe(REFERENCE_PRICING_DATE);
      expect(entry.effectiveDate).toBe("2026-12-20");
      expect(entry.sourceAssumptions).toContain("list rate");
      expect(entry.tiers.length).toBeGreaterThan(0);
    }
    expect(OPEN_WEIGHT_REFERENCE_PRICING.every((entry) => entry.sourceUrl === FIREWORKS_PRICING_SOURCE)).toBe(true);
    expect(CLOSED_CLAUDE_REFERENCE_PRICING.every((entry) => entry.sourceUrl === CLAUDE_PRICING_SOURCE)).toBe(true);
    expect(REFERENCE_PRICING_METADATA).toMatchObject({
      provenance: "ESTIMATED",
      currency: "USD",
      effectiveDate: "2026-12-20",
    });
  });

  it("includes the current Claude Standard rates and keeps retired models out of the table", () => {
    const rows = new Map(CLOSED_CLAUDE_REFERENCE_PRICING.map((entry) => [entry.modelId, entry]));
    expect(rows.get("claude-opus-5-5")?.tiers[0]).toMatchObject({
      inputUsdPerMillion: 4, cachedInputUsdPerMillion: 0.2, outputUsdPerMillion: 20,
    });
    expect(rows.get("claude-sonnet-5-5")?.tiers[0]).toMatchObject({
      inputUsdPerMillion: 2, cachedInputUsdPerMillion: 0.1, outputUsdPerMillion: 10,
    });
    expect(rows.get("claude-fable-5-2")?.tiers[0]).toMatchObject({
      inputUsdPerMillion: 8, cachedInputUsdPerMillion: 0.2, outputUsdPerMillion: 40,
    });
    expect(rows.has("claude-opus-4")).toBe(false);
    expect(rows.has("claude-opus-4-1")).toBe(false);
  });

  it("prices the open-weight served slugs observed from live Nexus Auto", () => {
    const rows = new Map(OPEN_WEIGHT_SERVED_VARIANT_PRICING.map((entry) => [entry.modelId.split("/").at(-1), entry]));
    expect(rows.get("glm-5p3")?.tiers[0]).toMatchObject({ inputUsdPerMillion: 1.4, cachedInputUsdPerMillion: 0.26, outputUsdPerMillion: 4.4 });
    expect(rows.get("deepseek-v4p1-flash-1214-ultrafast")?.tiers[0]).toMatchObject({ inputUsdPerMillion: 0.375, cachedInputUsdPerMillion: 0.0075, outputUsdPerMillion: 1.5 });
    expect(rows.get("kimi-k3p1-pro-ultrafast")?.tiers[0]).toMatchObject({ inputUsdPerMillion: 5, cachedInputUsdPerMillion: 0.5, outputUsdPerMillion: 25 });
    const cost = calculateRunCost("deepseek-v4p1-flash-1214-ultrafast", { promptTokens: 1_000_000, completionTokens: 1_000_000 });
    expect(cost).toMatchObject({ pricingFallback: false, matchedBy: "normalized", totalCostUsd: 1.875 });
  });
});

describe("model family classification", () => {
  it.each([
    ["accounts/fireworks/models/deepseek-v4p1-flash-1214", "open_weight"],
    ["glm-5p3-flash", "open_weight"],
    ["accounts/fireworks/models/qwen-future", "open_weight"],
    ["gpt-oss-120b", "open_weight"],
    ["claude-opus-5-5", "closed_claude"],
    ["claude-sonnet-5-5-20261201", "closed_claude"],
    ["anthropic/claude-haiku-5-5", "closed_claude"],
    ["claude-opus-5.5", "closed_claude"],
    ["gpt-6.2-sol", "closed_other"],
    ["o3-mini", "closed_other"],
    ["gemini-future", "closed_other"],
    ["auto", "unknown"],
    ["firerouter", "unknown"],
    ["", "unknown"],
    ["mystery-model", "unknown"],
  ])("classifies %s as %s from the served slug", (slug, expected) => {
    expect(classifyModelFamily(slug)).toBe(expected);
  });
});

describe("calculateRunCost", () => {
  it("prices cached and uncached input separately from output using the actual served model", () => {
    const cost = calculateRunCost("accounts/fireworks/models/deepseek-v4p1-flash-1214", {
      promptTokens: 1_000,
      cachedTokens: 400,
      completionTokens: 200,
    });
    expect(cost).toMatchObject({
      provenance: "ESTIMATED",
      currency: "USD",
      servedModel: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
      pricingModel: "accounts/fireworks/models/deepseek-v4p1-flash-1214",
      family: "open_weight",
      pricingFallback: false,
      matchedBy: "exact",
      effectiveDate: "2026-12-20",
      promptTokens: 1_000,
      cachedInputTokens: 400,
      uncachedInputTokens: 600,
      completionTokens: 200,
      ratesUsdPerMillionTokens: { input: 0.15, cachedInput: 0.003, output: 0.6 },
      inputCostUsd: 0.00009,
      cachedInputCostUsd: 0.0000012,
      outputCostUsd: 0.00012,
      totalCostUsd: 0.0002112,
    });
    expect(cost.assumptions).toEqual([]);
  });

  it("matches short served slugs and normalises dated Claude snapshots", () => {
    const short = calculateRunCost("glm-5p3-flash", { promptTokens: 1_000_000, completionTokens: 1_000_000 });
    expect(short).toMatchObject({
      pricingModel: "accounts/fireworks/models/glm-5p3-flash",
      matchedBy: "normalized",
      pricingFallback: false,
      totalCostUsd: 0.65,
    });
    const snapshot = calculateRunCost("claude-opus-5-5-20261201", { promptTokens: 1_000_000, completionTokens: 1_000_000 });
    expect(snapshot).toMatchObject({
      pricingModel: "claude-opus-5-5",
      family: "closed_claude",
      matchedBy: "normalized",
      pricingFallback: false,
      totalCostUsd: 24,
    });
  });

  it("applies Claude Opus 5.5 cache-read and output rates for a 100%-Claude baseline", () => {
    const usage = { promptTokens: 100_000, cachedTokens: 20_000, completionTokens: 10_000 };
    const cost = calculateClaudeBaselineCost(usage);
    expect(DEFAULT_CLAUDE_BASELINE_MODEL).toBe("claude-opus-5-5");
    expect(cost).toMatchObject({
      provenance: "ESTIMATED",
      pricingModel: "claude-opus-5-5",
      family: "closed_claude",
      matchedBy: "exact",
      inputCostUsd: 0.32,
      cachedInputCostUsd: 0.004,
      outputCostUsd: 0.2,
      totalCostUsd: 0.524,
    });
  });

  it("selects Claude Haiku 5.5 long-context pricing using total prompt tokens including cached input", () => {
    const atLimit = calculateRunCost("claude-haiku-5-5", { promptTokens: 100_000, cachedTokens: 50_000, completionTokens: 10_000 });
    expect(atLimit).toMatchObject({
      pricingTier: "Prompts up to 100,000 tokens",
      ratesUsdPerMillionTokens: { input: 0.1, cachedInput: 0.01, output: 0.5 },
      inputCostUsd: 0.005,
      cachedInputCostUsd: 0.0005,
      outputCostUsd: 0.005,
      totalCostUsd: 0.0105,
    });
    const overLimit = calculateRunCost("claude-haiku-5-5", { promptTokens: 100_001, cachedTokens: 50_000, completionTokens: 10_000 });
    expect(overLimit).toMatchObject({
      pricingTier: "Prompts over 100,000 tokens",
      ratesUsdPerMillionTokens: { input: 0.5, cachedInput: 0.05, output: 2.5 },
    });
    expect(overLimit.totalCostUsd).toBeCloseTo((50_001 * 0.5 + 50_000 * 0.05 + 10_000 * 2.5) / 1_000_000, 12);
    expect(overLimit.assumptions).toContain("Rate tier selected using total promptTokens, including cached input.");
  });

  it("flags pricingFallback for unknown Claude, closed-other, and completely unknown slugs", () => {
    const unknownClaude = calculateRunCost("claude-opus-9-future", { promptTokens: 1_000_000, completionTokens: 1_000_000 });
    expect(unknownClaude).toMatchObject({
      family: "closed_claude",
      pricingFallback: true,
      matchedBy: "fallback",
      pricingModel: "unknown-model-conservative-ceiling",
      ratesUsdPerMillionTokens: {
        input: UNKNOWN_MODEL_FALLBACK_RATES.inputUsdPerMillion,
        cachedInput: UNKNOWN_MODEL_FALLBACK_RATES.cachedInputUsdPerMillion,
        output: UNKNOWN_MODEL_FALLBACK_RATES.outputUsdPerMillion,
      },
      totalCostUsd: 60,
    });
    expect(unknownClaude.assumptions[0]).toContain("Unknown served slug");
    expect(calculateRunCost("gpt-6.2-sol", { promptTokens: 10, completionTokens: 10 })).toMatchObject({
      family: "closed_other", pricingFallback: true,
    });
    expect(calculateRunCost("", { promptTokens: 10, completionTokens: 10 })).toMatchObject({
      family: "unknown", pricingFallback: true,
    });
  });

  it("records an assumption when cachedTokens is unavailable instead of inventing a cache hit", () => {
    const cost = calculateRunCost("accounts/fireworks/models/glm-5p3-flash", { promptTokens: 1_000_000, completionTokens: 0 });
    expect(cost.cachedInputTokens).toBe(0);
    expect(cost.inputCostUsd).toBe(0.15);
    expect(cost.assumptions).toEqual([
      "cachedTokens was absent; all prompt tokens were priced at the uncached input rate.",
    ]);
  });

  it("supports zero-token usage without producing NaN", () => {
    const cost = calculateRunCost("accounts/fireworks/models/nemotron-lightning-3p5-30b-a3b", {
      promptTokens: 0,
      cachedTokens: 0,
      completionTokens: 0,
    });
    expect(cost.totalCostUsd).toBe(0);
    expect(cost.inputCostUsd).toBe(0);
    expect(cost.outputCostUsd).toBe(0);
  });

  it.each([
    { promptTokens: -1, completionTokens: 1 },
    { promptTokens: 1.5, completionTokens: 1 },
    { promptTokens: 1, completionTokens: Number.NaN },
    { promptTokens: 10, cachedTokens: 11, completionTokens: 1 },
    { promptTokens: 10, cachedTokens: -1, completionTokens: 1 },
  ])("rejects invalid token counts: %o", (usage) => {
    expect(() => calculateRunCost("claude-opus-5-5", usage)).toThrow(RangeError);
  });
});
