# CutoverProof inference engine

The server-side engine lives in `src/lib/fireworks.ts`, `src/lib/pricing.ts`, and `src/lib/savings.ts`. It reads `FIREWORKS_API_KEY`, optional `ANTHROPIC_API_KEY`, and `FIREWORKS_ACCOUNT_ID` from the server environment. Never import these modules into a client component or expose those variables with `NEXT_PUBLIC_`.

## Live requests and telemetry

- Chat requests go to `https://api.fireworks.ai/inference/v1/chat/completions` with `stream: true` and `stream_options.include_usage: true`.
- Nexus Auto and explicit Claude requests attach `x-anthropic-api-key` only when `ANTHROPIC_API_KEY` is set. Otherwise Nexus uses the account-level Anthropic Provider Key. Direct Fireworks open-weight requests do not receive that header.
- `ttftMs`, `totalLatencyMs`, `outputTokensPerSec`, prompt/completion/cached tokens, `finishReason`, and the actual `servedModel` are recorded only from a completed live stream. Every telemetry value carries `provenance: "MEASURED"`. Missing telemetry remains absent.
- TTFT starts at the first non-empty content or tool-call delta. Throughput uses the requested formula and is omitted when generation time is zero. The served-model header takes precedence over the streamed `model` field.
- `runParallelReplay` defaults to 16 concurrent requests, a 30-second per-request timeout, and two retries with exponential backoff for HTTP 429/503 only. Non-retryable transport failures and timeouts are surfaced as sanitized errors without response bodies or credentials.
- `onEvent` emits stage, request, content/tool delta, retry, completion, error, and verdict events for live UIs.

## Modes

1. `open_with_claude_escalation` (default) sends verifiable traces to a pinned Fireworks open-weight model (`deepseek-v4p1-flash-1214` by default, or `glm-5p3-flash`). Only traces with deterministic Tier 1–3 failures are escalated to an explicit Claude model through Nexus. The default is `claude-opus-5-5`; `claudeModel` can select another Claude ID. Nexus documents no forced-Claude escalation flag for `auto`, so escalation never claims that an Auto response is guaranteed to be Claude. The same verifier decides `ESCALATED_PROVEN` or `BLOCKED_PIN_BASELINE`.
2. `nexus_auto` sends every trace to `model: "auto"` and reports the actual served-model mix plus deterministic parity. Subjective traces are still measured for the mix but always receive `UNVERIFIABLE_SUBJECTIVE`.
3. `live_custom_prompt` races an explicit Claude baseline, the pinned open-weight model, and `auto` in parallel against the same prompt, optional JSON Schema, and optional tools. An object JSON Schema is sent as Fireworks `response_format`; both candidates are verified against the live Claude response. Without a schema, a text baseline requires exact-text parity and a tool-only baseline requires tool-call parity.

Dry-run simulation is used only when `dryRun: true` or `FIREWORKS_API_KEY` is absent. Every simulated result and the top-level result carry `executionMode: "DRY_RUN_SIMULATED"`. Simulation copies recorded trace baselines for replay modes and never invents metrics, costs, served models, or live custom-prompt answers.

## Reference cost math

`calculateRunCost(servedModel, { promptTokens, completionTokens, cachedTokens })` returns an `ESTIMATED` cost object, not an invoice. `promptTokens` includes cached input. It separates uncached input, cached input, and output, matches the actual served slug, and sets `pricingFallback: true` for unrecognized slugs using a clearly labelled conservative ceiling. `claudeBaselineEstimate` prices the same measured tokens at `claude-opus-5-5` for the 100%-Claude comparison.

Reference rates were checked on **2026-12-20**:

- Fireworks: public Standard serverless list rates from <https://docs.fireworks.ai/serverless/pricing>. The five requested base slugs and their input/output rates match that table; cached-input rates come from the same table. Additional entries cover `glm-5p3` and the Ultra-fast Preview served slugs observed from live Nexus Auto (`deepseek-v4p1-flash-1214-ultrafast`, `kimi-k3p1-pro-ultrafast`) at their separately listed public rates. Priority, Spot, Flex and US-only variants are excluded, as are discounts, credits, and taxes.
- Claude: first-party Anthropic Standard global API list rates from <https://platform.claude.com/docs/en/about-claude/pricing>. Cached input is the cache-read rate. Batch/fast-mode pricing, the 1.1x US-only premium, cloud-marketplace pricing, discounts, credits, and taxes are excluded. Claude Haiku 5.5 uses its published total-prompt-token threshold.

Nexus can bill closed-model turns to a subscription or connected provider account. Public list-price calculations are estimates, not provider invoices.

## Usage Savings adapter

`fetchUsageSavings()` (also exported as `queryUsageSavings`) calls `POST https://api.fireworks.ai/v1/accounts/{FIREWORKS_ACCOUNT_ID}/usageSavings:query` for seven UTC calendar days including today, grouped by `["MODEL"]`. It converts the API's protobuf-style USD money objects and string token counts, follows `nextPageToken`, and uses the API's precomputed `total` for window totals.

It returns `{ available: true, rows, totalActualCost, totalOpusBaselineCost, totalSavings, window, basis? }` or `{ available: false, reason }`. Missing configuration, HTTP failures, transport failures, and malformed responses never throw and never include credentials. The figures are Fireworks' public-list-price savings estimates, not invoice amounts.
