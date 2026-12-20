# CutoverProof Build Log

**Built for the Fireworks Ultra-fast Buildathon — Startup Track, Open + closed weights**

This log records how the project was assembled in Codex and where Fireworks Nexus open and closed models entered the workflow. Codex was the coding agent for implementation, tests, build verification and live-run analysis. The session did not expose a per-turn model-routing receipt for Codex itself, so this log does not claim which underlying model served any particular coding turn. Fireworks Nexus Auto was exercised directly by the product and benchmark; its actual served-model receipts are recorded below.

## Build phases

| Phase | What Codex built | Verification and open/closed evidence |
| - | - | - |
| 1. Deterministic verifier foundation | Strict TypeScript trace/result types, four-tier verifier (schema, tool AST/safety, grounding/arithmetic, clustering), Next.js 15 + Tailwind + Vitest setup, `AGENTS.md` guardrails. | Offline test suite passed at that checkpoint, including adversarial verifier cases. No provider calls. Established the rule that subjective traces can never be auto-certified green. |
| 2. Nexus inference and FinOps layer | Streaming SSE client for Fireworks chat completions, TTFT/latency/token/throughput telemetry, `x-anthropic-api-key` handling, retries/timeouts/concurrency, three replay modes, dated pricing, 100%-Claude comparison, Usage Savings adapter. | Mocked streaming tests covered TTFT, tok/s, served-model headers, credential handling, retry/backoff, concurrency cap and Stage 1 → Stage 2 escalation. |
| 3. Datasets, importer, compiler and Shadow Proxy | Three synthetic reference suites (60 traces), multi-format JSON/JSONL importer, deterministic certificate/policy/middleware/LiteLLM/regression compiler, deterministic ZIP export, process-local shadow receipt store and proxy routes. | Baselines checked against their own deterministic contracts. Compiler tests verified SHA-256 certificates, valid YAML, transpiled middleware/regression suites and ZIP stability. |
| 4. Judge workbench and streaming APIs | Dark developer/FinOps console at `/`, SSE replay and live-race routes, matrix wall, receipt drawer, cluster routing table, live race card, Shadow Proxy UI and export/savings panels. | Headless Chrome checks covered desktop and mobile layouts, dry-run replay streaming, EventSource receipt connection and same-origin proxy authorization. Offline API tests included mocked live Stage 1 failure → proven Claude escalation → compiled artifacts. |
| 5. Reproducible live benchmark | `scripts/benchmark.ts`, npm benchmark command, raw JSON evidence and judge documentation. | Ran all 60 traces live in three configurations through Fireworks Nexus on 2026-12-20. Results and concrete verifier catches are recorded in `BENCHMARKS.md`. |

## How Fireworks Nexus open + closed was used

- **Open-weight serving:** Direct benchmark calls and the default product Stage 1 target `accounts/fireworks/models/deepseek-v4p1-flash-1214`. `glm-5p3-flash` is available as an alternate selector.
- **Closed Claude through Nexus:** Escalation and live-race baseline use an explicit Claude model ID through the same Fireworks endpoint. This avoids pretending that an `auto` response is guaranteed to be Claude. The benchmark run used `claude-opus-5-5` with the Nexus account-level Provider Key; no `ANTHROPIC_API_KEY` header was configured.
- **Nexus Auto (`model: "auto"`):** Exercised in the benchmark's third arm and selectable in the workbench. It dynamically returned both open and closed models in the same 60-trace run.
- **Credential handling:** The live benchmark read the signed-in Nexus CLI's stored Fireworks key into the benchmark process only. No key was printed, logged, committed or written to `benchmarks/latest-run.json`; the runner refuses simulated output and scans for configured credential strings before writing.

## Live benchmark observations

Final run receipt: `2026-12-20T03:19:26.450Z` → `2026-12-20T03:20:14.591Z` UTC.

| Configuration | Outcome observed | What it demonstrated |
| - | - | - |
| Fireworks Ultra-Fast Open Only | 38 safe, 19 blocked, 3 unverifiable; estimated run cost `$0.00725542` vs `$0.23649880` Claude list-price baseline. | The open model was dramatically cheaper, but not safe to certify blindly: 31.67% of traces failed deterministic checks. |
| Hybrid Open + Claude Escalation | 38 safe, 18 proven escalations, 1 blocked, 3 unverifiable; estimated cost `$0.05437322`. | Automatic escalation repaired 18 of 19 failures while cutting estimated spend versus 100%-Claude pricing by 76.36%. The one persistent failure stayed blocked. |
| Nexus Auto (`model: "auto"`) | 45 safe, 8 deterministic failures, 5 timeouts, 2 unverifiable; 55 completed runs. | Dynamic routing actually mixed models: 35 DeepSeek Ultra-fast, 1 GLM 5.3, 1 GLM 5.3 Flash, 1 Kimi K3.1 Pro Ultra-fast and 17 Claude Opus 5.5 responses. It achieved 75% parity but exposed the need for a deterministic safety net and explicit timeout handling. |

The benchmark also exposed a real pricing-table gap during development: Auto returned Ultra-fast Preview and `glm-5p3` served slugs not present in the original five-slug table. Those documented public rates were added, then the live benchmark was rerun. The published raw JSON is from that corrected rerun and reports `pricingFallback: false` for all three configurations.

## Notable engineering decisions

- Deterministic verification is separate from model generation. Claude escalation is only `ESCALATED_PROVEN` after its separate replay passes the exact same verifier.
- Synthetic reference baselines do not invent latency or cost; unmeasured fields are `null`. The benchmark's latency and throughput are measured live, while dollars remain explicitly estimated from measured tokens and dated rates.
- The compiler never produces production artifacts from simulated runs. The workbench makes dry-run mode visible in amber and keeps unavailable metrics absent.
- Middleware exports only exact replay fingerprints to open or escalated routes; unseen requests stay pinned to Claude. This trades coverage for a conservative cutover guarantee.
- Real benchmark exceptions are preserved in raw JSON. Nexus Auto's five timeouts are counted as blocked and excluded from completed-run denominators; they are not hidden or converted into failures or successes.
- Shadow Proxy streaming is asynchronous from the Claude primary response. Receipts contain model IDs, verdicts, diff codes and structural features rather than prompts or response bodies.

## Verification trail

Final verification completed: `npm run typecheck` passed, `npm test` passed **156 tests across 8 files**, `npm run proof:export` compiled artifacts from the live benchmark and passed generated `tsc --noEmit` plus Vitest checks, and `npm run build` produced the Next.js standalone server successfully. The offline suite makes no provider calls; only `npm run benchmark` spends API budget. See [BENCHMARKS.md](BENCHMARKS.md) for exact evidence and [LIMITATIONS.md](LIMITATIONS.md) for the boundaries of the claims.
