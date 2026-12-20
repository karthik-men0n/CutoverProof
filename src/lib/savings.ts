/**
 * Adapter for Fireworks Nexus Query Usage Savings.
 * Docs: https://docs.fireworks.ai/api-reference/query-usage-savings
 *
 * Values are Fireworks' public-list-price estimates, not invoice amounts.
 */

export const FIREWORKS_USAGE_SAVINGS_BASE_URL = "https://api.fireworks.ai/v1/accounts";
export const USAGE_SAVINGS_LOOKBACK_DAYS = 7;
const DEFAULT_USAGE_SAVINGS_TIMEOUT_MS = 15_000;
const MAX_SAVINGS_PAGES = 20;

export interface UsageSavingsDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export interface UsageSavingsWindow {
  /** Inclusive UTC day. */
  readonly startDate: UsageSavingsDate;
  /** Exclusive UTC day: the day after the final included day. */
  readonly endDate: UsageSavingsDate;
}

export interface UsageSavingsRow {
  readonly model: string;
  readonly unknownModel: boolean;
  readonly actualCostUsd: number;
  readonly opusBaselineCostUsd: number;
  readonly estimatedSavingsUsd: number;
  readonly estimatedSavingsFraction?: number;
  readonly cacheHitRateFraction?: number;
  readonly inputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheWriteInputTokens: number;
  readonly outputTokens: number;
}

export interface UsageSavingsBasis {
  readonly baselineProvider?: string;
  readonly baselineModelId?: string;
  readonly priceVersionIds?: readonly string[];
}

export interface UsageSavingsAvailable {
  readonly available: true;
  readonly rows: readonly UsageSavingsRow[];
  readonly totalActualCost: number;
  /** Baseline cost returned by Fireworks; currently Claude Opus 5.5 by default. */
  readonly totalOpusBaselineCost: number;
  readonly totalSavings: number;
  readonly window: UsageSavingsWindow;
  readonly basis?: UsageSavingsBasis;
}

export interface UsageSavingsUnavailable {
  readonly available: false;
  readonly reason: string;
}

export type UsageSavingsResult = UsageSavingsAvailable | UsageSavingsUnavailable;

export interface UsageSavingsEnvironment {
  readonly FIREWORKS_API_KEY?: string;
  readonly FIREWORKS_ACCOUNT_ID?: string;
}

export interface UsageSavingsDependencies {
  readonly fetchImpl?: typeof fetch;
  readonly env?: UsageSavingsEnvironment;
  readonly now?: () => Date;
  readonly timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function utcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function toDateParts(date: Date): UsageSavingsDate {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

/** Seven UTC calendar days including today, expressed as an exclusive end date. */
export function lastSevenUtcDays(now: Date): UsageSavingsWindow {
  if (!Number.isFinite(now.getTime())) throw new RangeError("A valid clock is required.");
  const today = utcDay(now);
  const start = new Date(today.getTime() - (USAGE_SAVINGS_LOOKBACK_DAYS - 1) * 86_400_000);
  const end = new Date(today.getTime() + 86_400_000);
  return { startDate: toDateParts(start), endDate: toDateParts(end) };
}

function parseMoneyUsd(raw: unknown): number | undefined {
  if (!isRecord(raw) || raw.currencyCode !== "USD") return undefined;
  let units: bigint;
  if (typeof raw.units === "string" && /^-?\d+$/.test(raw.units)) {
    units = BigInt(raw.units);
  } else if (typeof raw.units === "number" && Number.isSafeInteger(raw.units)) {
    units = BigInt(raw.units);
  } else {
    return undefined;
  }
  const nanos = raw.nanos ?? 0;
  if (typeof nanos !== "number" || !Number.isSafeInteger(nanos) || Math.abs(nanos) > 999_999_999) return undefined;
  if ((units > BigInt(0) && nanos < 0) || (units < BigInt(0) && nanos > 0)) return undefined;
  const totalNanos = units * BigInt(1_000_000_000) + BigInt(nanos);
  const amount = Number(totalNanos) / 1_000_000_000;
  return Number.isFinite(amount) ? amount : undefined;
}

function parseTokenCount(raw: unknown): number | undefined {
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

function parseOptionalFraction(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function parseSavingsRow(raw: unknown, requireDimensions: boolean): UsageSavingsRow | undefined {
  if (!isRecord(raw)) return undefined;
  const actualCostUsd = parseMoneyUsd(raw.actualTotalCost);
  const opusBaselineCostUsd = parseMoneyUsd(raw.baselineCost);
  const estimatedSavingsUsd = parseMoneyUsd(raw.estimatedSavings);
  const inputTokens = parseTokenCount(raw.inputTokens);
  const cacheReadInputTokens = parseTokenCount(raw.cacheReadInputTokens);
  const cacheWriteInputTokens = parseTokenCount(raw.cacheWriteInputTokens);
  const outputTokens = parseTokenCount(raw.outputTokens);
  if (
    actualCostUsd === undefined || opusBaselineCostUsd === undefined || estimatedSavingsUsd === undefined ||
    inputTokens === undefined || cacheReadInputTokens === undefined || cacheWriteInputTokens === undefined || outputTokens === undefined
  ) {
    return undefined;
  }
  let model = "";
  let unknownModel = false;
  if (requireDimensions) {
    if (!isRecord(raw.dimensions)) return undefined;
    if (raw.dimensions.model !== undefined && typeof raw.dimensions.model !== "string") return undefined;
    if (raw.dimensions.unknownModel !== undefined && typeof raw.dimensions.unknownModel !== "boolean") return undefined;
    model = raw.dimensions.model ?? "";
    unknownModel = raw.dimensions.unknownModel ?? false;
  }
  const estimatedSavingsFraction = parseOptionalFraction(raw.estimatedSavingsFraction);
  const cacheHitRateFraction = parseOptionalFraction(raw.cacheHitRateFraction);
  return {
    model,
    unknownModel,
    actualCostUsd,
    opusBaselineCostUsd,
    estimatedSavingsUsd,
    ...(estimatedSavingsFraction === undefined ? {} : { estimatedSavingsFraction }),
    ...(cacheHitRateFraction === undefined ? {} : { cacheHitRateFraction }),
    inputTokens,
    cacheReadInputTokens,
    cacheWriteInputTokens,
    outputTokens,
  };
}

function parseBasis(raw: unknown): UsageSavingsBasis | undefined {
  if (!isRecord(raw)) return undefined;
  const baselineProvider = typeof raw.baselineProvider === "string" ? raw.baselineProvider : undefined;
  const baselineModelId = typeof raw.baselineModelId === "string" ? raw.baselineModelId : undefined;
  const priceVersionIds = Array.isArray(raw.priceVersionIds) && raw.priceVersionIds.every((item) => typeof item === "string")
    ? raw.priceVersionIds as string[]
    : undefined;
  if (baselineProvider === undefined && baselineModelId === undefined && priceVersionIds === undefined) return undefined;
  return {
    ...(baselineProvider === undefined ? {} : { baselineProvider }),
    ...(baselineModelId === undefined ? {} : { baselineModelId }),
    ...(priceVersionIds === undefined ? {} : { priceVersionIds }),
  };
}

async function fetchPage(
  url: string,
  body: Record<string, unknown>,
  apiKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: true; json: unknown } | { ok: false; reason: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, reason: `Fireworks Usage Savings request failed (HTTP ${response.status}).` };
    }
    try {
      return { ok: true, json: await response.json() };
    } catch {
      return { ok: false, reason: "Fireworks Usage Savings returned invalid JSON." };
    }
  } catch {
    return { ok: false, reason: "Fireworks Usage Savings request failed." };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Queries the last seven UTC calendar days grouped by model. Missing
 * configuration, transport errors, and malformed responses return
 * { available: false } and never throw.
 */
export async function fetchUsageSavings(
  dependencies: UsageSavingsDependencies = {},
): Promise<UsageSavingsResult> {
  try {
    const env = dependencies.env ?? {
      FIREWORKS_API_KEY: process.env.FIREWORKS_API_KEY,
      FIREWORKS_ACCOUNT_ID: process.env.FIREWORKS_ACCOUNT_ID,
    };
    const apiKey = env.FIREWORKS_API_KEY?.trim();
    const accountId = env.FIREWORKS_ACCOUNT_ID?.trim();
    const missing = [!apiKey ? "FIREWORKS_API_KEY" : undefined, !accountId ? "FIREWORKS_ACCOUNT_ID" : undefined].filter(
      (name): name is string => name !== undefined,
    );
    if (missing.length) {
      return { available: false, reason: `Fireworks Usage Savings is not configured; missing ${missing.join(" and ")}.` };
    }
    const timeoutMs = dependencies.timeoutMs ?? DEFAULT_USAGE_SAVINGS_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return { available: false, reason: "Invalid Usage Savings timeout." };
    const now = dependencies.now?.() ?? new Date();
    let window: UsageSavingsWindow;
    try {
      window = lastSevenUtcDays(now);
    } catch {
      return { available: false, reason: "Invalid Usage Savings clock." };
    }
    const fetchImpl = dependencies.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
    const url = `${FIREWORKS_USAGE_SAVINGS_BASE_URL}/${encodeURIComponent(accountId!)}/usageSavings:query`;
    const rows: UsageSavingsRow[] = [];
    let totalActualCost: number | undefined;
    let totalOpusBaselineCost: number | undefined;
    let totalSavings: number | undefined;
    let basis: UsageSavingsBasis | undefined;
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_SAVINGS_PAGES; page += 1) {
      const requestBody: Record<string, unknown> = {
        startDate: window.startDate,
        endDate: window.endDate,
        groupBy: ["MODEL"],
        ...(pageToken ? { pageToken } : {}),
      };
      const response = await fetchPage(url, requestBody, apiKey!, fetchImpl, timeoutMs);
      if (!response.ok) return { available: false, reason: response.reason };
      const payload = response.json;
      if (!isRecord(payload) || !Array.isArray(payload.usageSavings)) {
        return { available: false, reason: "Fireworks Usage Savings returned an unexpected response." };
      }
      for (const rawRow of payload.usageSavings) {
        const row = parseSavingsRow(rawRow, true);
        if (!row) return { available: false, reason: "Fireworks Usage Savings returned a malformed row." };
        rows.push(row);
      }
      if (page === 0) {
        const total = parseSavingsRow(payload.total, false);
        if (!total) return { available: false, reason: "Fireworks Usage Savings returned a malformed total." };
        totalActualCost = total.actualCostUsd;
        totalOpusBaselineCost = total.opusBaselineCostUsd;
        totalSavings = total.estimatedSavingsUsd;
        basis = parseBasis(payload.basis);
      }
      if (payload.nextPageToken !== undefined && typeof payload.nextPageToken !== "string") {
        return { available: false, reason: "Fireworks Usage Savings returned an invalid page token." };
      }
      pageToken = payload.nextPageToken || undefined;
      if (!pageToken) break;
      if (page === MAX_SAVINGS_PAGES - 1) {
        return { available: false, reason: "Fireworks Usage Savings returned too many pages." };
      }
    }
    if (totalActualCost === undefined || totalOpusBaselineCost === undefined || totalSavings === undefined) {
      return { available: false, reason: "Fireworks Usage Savings returned no totals." };
    }
    return {
      available: true,
      rows,
      totalActualCost,
      totalOpusBaselineCost,
      totalSavings,
      window,
      ...(basis === undefined ? {} : { basis }),
    };
  } catch {
    return { available: false, reason: "Fireworks Usage Savings is unavailable." };
  }
}

/** Alias named after the API operation. */
export const queryUsageSavings = fetchUsageSavings;
