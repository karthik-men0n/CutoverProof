import { describe, expect, it, vi } from "vitest";
import {
  fetchUsageSavings,
  FIREWORKS_USAGE_SAVINGS_BASE_URL,
  lastSevenUtcDays,
  queryUsageSavings,
  type UsageSavingsEnvironment,
} from "../src/lib/savings";

// Synthetic protobuf-JSON fixtures. Amounts and tokens are not live account usage.
const ENV: UsageSavingsEnvironment = {
  FIREWORKS_API_KEY: "fw-savings-test-secret",
  FIREWORKS_ACCOUNT_ID: "acct_fixture",
};

function money(units: string, nanos = 0, currencyCode = "USD") {
  return { currencyCode, units, nanos };
}

function row(model: string, actual: string, baseline: string, savings: string, nanos = 0) {
  return {
    dimensions: { model, user: "", startDate: null, unknownModel: false, unattributedDimensions: [] },
    actualTotalCost: money(actual, nanos),
    baselineCost: money(baseline),
    estimatedSavings: money(savings),
    estimatedSavingsFraction: 0.5,
    cacheHitRateFraction: 0.25,
    inputTokens: "310000",
    cacheReadInputTokens: "1520000",
    cacheWriteInputTokens: "24000",
    outputTokens: "61000",
  };
}

const ROW_ONE = {
  ...row("accounts/fireworks/models/glm-5p3-flash", "2", "8", "6", 450_000_000),
  baselineCost: money("8", 900_000_000),
  estimatedSavings: money("6", 450_000_000),
};
const ROW_TWO = {
  ...row("claude-opus-5-5", "1", "1", "0"),
  actualTotalCost: money("1"),
  baselineCost: money("1"),
  estimatedSavings: money("0"),
  estimatedSavingsFraction: undefined,
  cacheHitRateFraction: undefined,
};
const TOTAL = {
  dimensions: { model: "", user: "", startDate: null, unknownModel: false, unattributedDimensions: [] },
  actualTotalCost: money("3", 450_000_000),
  baselineCost: money("9", 900_000_000),
  estimatedSavings: money("6", 450_000_000),
  inputTokens: "620000",
  cacheReadInputTokens: "3040000",
  cacheWriteInputTokens: "48000",
  outputTokens: "122000",
};
const BASIS = {
  baselineProvider: "PROVIDER_ANTHROPIC",
  baselineModelId: "claude-opus-5-5",
  priceVersionIds: ["fixture-price-version"],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("Usage Savings date window", () => {
  it("covers seven UTC calendar days including today with an exclusive end date", () => {
    expect(lastSevenUtcDays(new Date("2026-12-20T23:59:59.000Z"))).toEqual({
      startDate: { year: 2026, month: 12, day: 14 },
      endDate: { year: 2026, month: 12, day: 21 },
    });
    expect(lastSevenUtcDays(new Date("2027-01-02T00:00:00.000Z"))).toEqual({
      startDate: { year: 2026, month: 12, day: 27 },
      endDate: { year: 2027, month: 1, day: 3 },
    });
  });
});

describe("Fireworks Usage Savings adapter", () => {
  it("returns available:false without fetching when credentials are not configured", async () => {
    const fetchImpl = vi.fn();
    const missingBoth = await fetchUsageSavings({ fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    expect(missingBoth).toEqual({
      available: false,
      reason: "Fireworks Usage Savings is not configured; missing FIREWORKS_API_KEY and FIREWORKS_ACCOUNT_ID.",
    });
    const missingAccount = await fetchUsageSavings({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      env: { FIREWORKS_API_KEY: ENV.FIREWORKS_API_KEY },
    });
    expect(missingAccount).toEqual({
      available: false,
      reason: "Fireworks Usage Savings is not configured; missing FIREWORKS_ACCOUNT_ID.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("POSTs the documented seven-day model-grouped query and maps money objects and totals", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return jsonResponse({ usageSavings: [ROW_ONE, ROW_TWO], total: TOTAL, totalSize: 2, nextPageToken: "", basis: BASIS });
    }) as typeof fetch;
    const result = await fetchUsageSavings({
      fetchImpl,
      env: ENV,
      now: () => new Date("2026-12-20T12:00:00.000Z"),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${FIREWORKS_USAGE_SAVINGS_BASE_URL}/acct_fixture/usageSavings:query`);
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("authorization")).toBe(`Bearer ${ENV.FIREWORKS_API_KEY}`);
    expect(new Headers(calls[0].init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      startDate: { year: 2026, month: 12, day: 14 },
      endDate: { year: 2026, month: 12, day: 21 },
      groupBy: ["MODEL"],
    });
    expect(result).toMatchObject({
      available: true,
      totalActualCost: 3.45,
      totalOpusBaselineCost: 9.9,
      totalSavings: 6.45,
      window: {
        startDate: { year: 2026, month: 12, day: 14 },
        endDate: { year: 2026, month: 12, day: 21 },
      },
      basis: BASIS,
    });
    if (!result.available) throw new Error("Expected configured savings to be available.");
    expect(result.rows).toEqual([
      {
        model: "accounts/fireworks/models/glm-5p3-flash",
        unknownModel: false,
        actualCostUsd: 2.45,
        opusBaselineCostUsd: 8.9,
        estimatedSavingsUsd: 6.45,
        estimatedSavingsFraction: 0.5,
        cacheHitRateFraction: 0.25,
        inputTokens: 310_000,
        cacheReadInputTokens: 1_520_000,
        cacheWriteInputTokens: 24_000,
        outputTokens: 61_000,
      },
      {
        model: "claude-opus-5-5",
        unknownModel: false,
        actualCostUsd: 1,
        opusBaselineCostUsd: 1,
        estimatedSavingsUsd: 0,
        inputTokens: 310_000,
        cacheReadInputTokens: 1_520_000,
        cacheWriteInputTokens: 24_000,
        outputTokens: 61_000,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(ENV.FIREWORKS_API_KEY!);
  });

  it("preserves negative savings and negative money objects", async () => {
    const negativeRow = {
      ...ROW_ONE,
      actualTotalCost: money("5"),
      baselineCost: money("4"),
      estimatedSavings: money("-1"),
      estimatedSavingsFraction: -0.25,
    };
    const negativeTotal = {
      ...TOTAL,
      actualTotalCost: money("5"),
      baselineCost: money("4"),
      estimatedSavings: money("-1"),
    };
    const fetchImpl = (async () => jsonResponse({ usageSavings: [negativeRow], total: negativeTotal })) as typeof fetch;
    const result = await fetchUsageSavings({ fetchImpl, env: ENV, now: () => new Date("2026-12-20T00:00:00Z") });
    expect(result).toMatchObject({ available: true, totalActualCost: 5, totalOpusBaselineCost: 4, totalSavings: -1 });
    if (result.available) expect(result.rows[0].estimatedSavingsUsd).toBe(-1);
  });

  it("follows nextPageToken, keeps the first-page total, and exposes the queryUsageSavings alias", async () => {
    const bodies: unknown[] = [];
    let page = 0;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      page += 1;
      if (page === 1) return jsonResponse({ usageSavings: [ROW_ONE], total: TOTAL, nextPageToken: "page-two" });
      return jsonResponse({ usageSavings: [ROW_TWO], total: TOTAL, nextPageToken: "" });
    }) as typeof fetch;
    const result = await queryUsageSavings({ fetchImpl, env: ENV, now: () => new Date("2026-12-20T00:00:00Z") });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toHaveProperty("pageToken");
    expect(bodies[1]).toMatchObject({ pageToken: "page-two", groupBy: ["MODEL"] });
    expect(result).toMatchObject({ available: true, totalActualCost: 3.45, totalOpusBaselineCost: 9.9, totalSavings: 6.45 });
    if (result.available) expect(result.rows.map((entry) => entry.model)).toEqual([
      "accounts/fireworks/models/glm-5p3-flash", "claude-opus-5-5",
    ]);
  });

  it.each([
    ["HTTP failure", new Response("denied", { status: 403 }), "Fireworks Usage Savings request failed (HTTP 403)."],
    ["invalid JSON", new Response("not-json", { status: 200 }), "Fireworks Usage Savings returned invalid JSON."],
    ["missing total", jsonResponse({ usageSavings: [] }), "Fireworks Usage Savings returned a malformed total."],
    ["missing rows", jsonResponse({ total: TOTAL }), "Fireworks Usage Savings returned an unexpected response."],
    ["non-USD money", jsonResponse({ usageSavings: [], total: { ...TOTAL, actualTotalCost: money("3", 0, "EUR") } }), "Fireworks Usage Savings returned a malformed total."],
    ["inconsistent money signs", jsonResponse({ usageSavings: [], total: { ...TOTAL, actualTotalCost: money("-3", 1) } }), "Fireworks Usage Savings returned a malformed total."],
  ])("degrades gracefully on %s", async (_name, response, reason) => {
    const fetchImpl = (async () => response.clone()) as typeof fetch;
    const result = await fetchUsageSavings({ fetchImpl, env: ENV, now: () => new Date("2026-12-20T00:00:00Z") });
    expect(result).toEqual({ available: false, reason });
    expect(JSON.stringify(result)).not.toContain(ENV.FIREWORKS_API_KEY!);
  });

  it("returns available:false rather than throwing on transport errors", async () => {
    const fetchImpl = (async () => { throw new TypeError("network unavailable"); }) as typeof fetch;
    await expect(fetchUsageSavings({
      fetchImpl,
      env: ENV,
      now: () => new Date("2026-12-20T00:00:00Z"),
    })).resolves.toEqual({ available: false, reason: "Fireworks Usage Savings request failed." });
  });
});
