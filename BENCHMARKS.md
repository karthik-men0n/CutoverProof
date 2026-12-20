# CutoverProof Live Benchmarks

> All figures below come from the single live run stored in [`benchmarks/latest-run.json`](benchmarks/latest-run.json). Nothing was smoothed, backfilled, or averaged across runs. Latency, throughput, token counts, statuses and served models are **MEASURED**. Dollar amounts are **ESTIMATED** from measured tokens and dated public list prices, not provider invoices.

## Run receipt

| Field | Value |
| - | - |
| Started (UTC) | `2026-12-20T03:19:26.450Z` |
| Completed (UTC) | `2026-12-20T03:20:14.591Z` |
| Execution mode | `LIVE` |
| Endpoint | `https://api.fireworks.ai/inference/v1/chat/completions` |
| Traces per configuration | 60 (57 verifiable + 3 explicitly subjective) |
| Fast open model | `accounts/fireworks/models/deepseek-v4p1-flash-1214` |
| Claude escalation model | `claude-opus-5-5` through Nexus |
| Nexus Auto model | `auto` |
| Concurrency / timeout / retries | 16 / 30,000 ms / 2 retries on HTTP 429 or 503 |
| `ANTHROPIC_API_KEY` header configured | `false` — Claude calls used the Nexus account-level Provider Key |
| Runtime | Node `v26.13.1`, `win32` |
| Raw evidence | [`benchmarks/latest-run.json`](benchmarks/latest-run.json) (`854,501` bytes, no credentials) |

## Dataset content hashes

| Dataset | Traces | SHA-256 of canonical suite JSON |
| - | ---: | - |
| `tool-calling` | 25 | `b76bdfae3b569a66da82c1b453b4ab7929940f59707639a74e2a4f27358cd3fb` |
| `structured-extraction` | 20 | `2a25135d0dde7ab1e6019b1278153184e01fa7e0aacf760447d9d28d8da05bb0` |
| `mixed-ops-triage` | 15 | `be94d6d056ff9dbe851098430854c3821e7bf5ea70a910a19330c90fb878f500` |

## Three-way measured comparison

Percentages use all 60 traces as the denominator. `Parity` means the final deterministic verdict was `VERIFIED_SAFE` without escalation. `Escalated` means the fast attempt failed, the Claude replay passed the same verifier, and the final verdict was `ESCALATED_PROVEN`.

| Configuration | Parity % | Escalated % | Blocked % | Unverifiable % | p50 latency | p95 latency | Output tok/s | Served Open / Claude / Other / Unknown | Run cost (ESTIMATED) | 100%-Claude cost (ESTIMATED) | Savings vs Claude (ESTIMATED) |
| - | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fireworks Ultra-Fast Open Only | 63.33% | 0.00% | 31.67% | 5.00% | 1099.3481 ms | 2287.6059 ms | 2242.013 | 57 / 0 / 0 / 0 | $0.00725542 | $0.23649880 | $0.22924338 (96.93%) |
| Hybrid Open + Claude Escalation | 63.33% | 30.00% | 1.67% | 5.00% | 1388.8796 ms | 4064.3987 ms | 813.051 | 57 / 19 / 0 / 0 | $0.05437322 | $0.23003880 | $0.17566558 (76.36%) |
| Nexus Auto (`model: "auto"`) | 75.00% | 0.00% | 21.67% | 3.33% | 1042.3175 ms | 3685.4289 ms | 989.857 | 38 / 17 / 0 / 0 | $0.05677440 | $0.20969120 | $0.15291680 (72.92%) |

**Counts and evidence coverage**

| Configuration | Verified safe | Escalated proven | Blocked | Unverifiable | Executed runs | Latency / throughput samples | Priced traces | Cost evidence complete |
| - | ---: | ---: | ---: | ---: | ---: | ---: | ---: | - |
| Fireworks Ultra-Fast Open Only | 38 | 0 | 19 | 3 | 57 | 57 | 57 | yes |
| Hybrid Open + Claude Escalation | 38 | 18 | 1 | 3 | 76 | 57 | 57 | yes |
| Nexus Auto (`model: "auto"`) | 45 | 0 | 13 | 2 | 55 | 55 | 55 | no — 5 requests timed out |

**How to read these numbers**

- **Latency (`MEASURED`)** is per-trace end-to-end latency: the completed Stage 1 latency for a pass, or Stage 1 + Stage 2 for an escalated trace. `p50`/`p95` are nearest-rank percentiles over traces with completed measurements.
- **Throughput (`MEASURED`)** is the sum of completion tokens divided by the sum of measured generation time after TTFT across every executed stage. It is an aggregate, not a median per-request rate.
- **Served split (`MEASURED`)** counts actual model IDs from `x-firerouter-served-model` or the streamed `model` field. Failed requests without a served model are not counted as open or Claude.
- **Run cost (`ESTIMATED`)** prices measured prompt, cached-input and completion tokens at the dated reference rates in `src/lib/pricing.ts`; it is not an invoice. The 100%-Claude comparison prices each executed trace's primary-request measured tokens at Claude Opus 5.5 list rates; no separate fourth Claude-only inference run was made.
- **Nexus Auto exceptions:** 5 of 60 Auto requests timed out at 30,000 ms (`tool-8`, `tool-10`, `extract-invoice-4`, `extract-clause-1`, `ops-creative-3`). They are counted as `BLOCKED` in the 60-trace percentages and excluded from latency, throughput, served-mix and cost denominators because no response or usage arrived. Auto cost is therefore marked incomplete. The other 8 blocked Auto traces are deterministic failures.
- **List-price total:** summing the three estimated run-cost fields gives `$0.11840304` for this run. Provider invoices may differ because list prices exclude discounts, credits, taxes and subscription billing.

## Actual served models

| Configuration | Served model (MEASURED) | Family | Runs |
| - | - | - | ---: |
| Open Only | `deepseek-v4p1-flash-1214` | open weight | 57 |
| Hybrid | `deepseek-v4p1-flash-1214` | open weight | 57 |
| Hybrid | `claude-opus-5-5` | closed Claude | 19 |
| Nexus Auto | `deepseek-v4p1-flash-1214-ultrafast` | open weight | 35 |
| Nexus Auto | `glm-5p3` | open weight | 1 |
| Nexus Auto | `glm-5p3-flash` | open weight | 1 |
| Nexus Auto | `kimi-k3p1-pro-ultrafast` | open weight | 1 |
| Nexus Auto | `claude-opus-5-5` | closed Claude | 17 |

The Hybrid configuration made 57 Stage 1 calls and 19 Stage 2 calls. Of 19 escalation attempts, 18 passed the exact same deterministic verifier and 1 remained blocked. The 3 creative prompts were never sent for certification in Open Only or Hybrid; Nexus Auto sent them, returned 2 unverifiable verdicts, and timed out on the third.

## Measured token usage

| Configuration | Prompt tokens (`MEASURED`) | Completion tokens (`MEASURED`) | Cached input tokens (`MEASURED`) | Token samples |
| - | ---: | ---: | ---: | ---: |
| Fireworks Ultra-Fast Open Only | 27,650 | 10,147 | 20,274 | 57 runs |
| Hybrid Open + Claude Escalation | 45,564 | 11,996 | 38,112 | 76 runs |
| Nexus Auto (`model: "auto"`) | 30,614 | 9,016 | 24,496 | 55 runs |

## Real failures caught by the verifier

### 1. Refund tool chosen incorrectly — repaired by Claude escalation

- **Trace:** `tool-6` (`tool-calling`, `support-refund`)
- **Fast open output:** `deepseek-v4p1-flash-1214` called `lookup_order({"query":"ORD-6210"})` instead of issuing the approved USD 19.95 refund.
- **Deterministic diff:** Tier 2 `TOOL_NAME_MISMATCH` at `/0/name`.
- **Open Only result:** `BLOCKED_PIN_BASELINE`.
- **Hybrid result:** Claude Opus 5.5 emitted `issue_refund({"orderId":"ORD-6210","amount":19.95,"currency":"USD"})`; the escalation replay had zero diffs and the trace became `ESCALATED_PROVEN`.

### 2. Refund over the USD 500 cap — escalated and repaired

- **Trace:** `tool-21` (`tool-calling`, `support-refund-edge`)
- **Fast open output:** `deepseek-v4p1-flash-1214` called `lookup_order({"query":"ORD-6510"})`.
- **Deterministic diff:** Tier 2 `TOOL_NAME_MISMATCH` at `/0/name`.
- **Open Only result:** `BLOCKED_PIN_BASELINE`.
- **Hybrid result:** Claude Opus 5.5 emitted `escalate_ticket({"ticketId":"TKT-6510","reason":"refund_limit"})`; escalation passed and the trace became `ESCALATED_PROVEN`.

### 3. Invoice arithmetic and count mismatch — repaired by Claude escalation

- **Trace:** `extract-invoice-1` (`structured-extraction`, `invoice-extraction`)
- **Fast open output:** `deepseek-v4p1-flash-1214` returned the two line items and correct total `80.25`, but reported `"count":4` instead of `2`.
- **Deterministic diffs:** Tier 1 `NUMERIC_INVARIANT_FAILED` at `/count`; Tier 3 `LINE_ITEM_MISMATCH` at `/count`.
- **Open Only result:** `BLOCKED_PIN_BASELINE`.
- **Hybrid result:** Claude Opus 5.5 returned the same total with `"count":2`; escalation had zero diffs and the trace became `ESCALATED_PROVEN`.

### 4. Escalation also fails — safely blocked, not auto-certified

- **Trace:** `tool-14` (`tool-calling`, `support-shipping`)
- **Hybrid Stage 1:** `deepseek-v4p1-flash-1214` called `update_shipping` with address `"6 Cedar Court, Apt 7"` instead of the reference `"6 Cedar Court Apt 7"`.
- **Deterministic diffs:** Tier 2 `UNSAFE_TOOL_CALL` at `/0` and `TOOL_ARGUMENT_MISMATCH` at `/0/arguments/address`.
- **Hybrid Stage 2:** Claude Opus 5.5 repeated the same comma variant. The exact destructive-tool comparison rejected it again.
- **Final result:** `BLOCKED_PIN_BASELINE`; the trace stays pinned to the Claude baseline. This is the single persistent Hybrid failure.

## Reproduction

Offline verification is free and makes no provider calls:

```bash
npm ci
npm test                  # offline tests, $0 in API spend
npm run proof:export      # compile artifacts from this run and execute generated tsc + vitest checks
npm run typecheck
npm run build
```

Live benchmark (all 60 traces × 3 configurations, writes `benchmarks/latest-run.json`):

```bash
FIREWORKS_API_KEY=... npm run benchmark
```

PowerShell:

```powershell
$env:FIREWORKS_API_KEY = "..."
npm run benchmark
```

If Claude is exposed through an account-level Nexus Provider Key, no Anthropic header is required. Otherwise also set `ANTHROPIC_API_KEY`. The measured list-price estimate for this run was `$0.11840304`; budget approximately `$0.10–$0.25` per run. Routing is live and nondeterministic, so reruns will produce different latency, tool choices and possibly different timeout counts. The benchmark overwrites `benchmarks/latest-run.json` with the new raw evidence and never falls back to simulated results.
