# CutoverProof

**Built for the Fireworks Ultra-fast Buildathon — Indie Track, Open + closed weights**

[![CI](https://github.com/karthik-men0n/CutoverProof/actions/workflows/ci.yml/badge.svg)](https://github.com/karthik-men0n/CutoverProof/actions/workflows/ci.yml)
**Live demo:** [https://cutoverproof.fly.dev](https://cutoverproof.fly.dev)

**Move production LLM traffic from Claude to Fireworks open-weight models without guessing which edge cases will break.** CutoverProof replays real traces across open and closed models, proves parity with deterministic code, escalates only failing clusters to Claude, and exports a production routing policy, middleware, LiteLLM config, regression suite and SHA-256 certificate.

![CutoverProof light Notion-style workbench showing the off-white sidebar, command box, pastel trace suite cards, Nexus telemetry strip and streaming Matrix Wall](docs/workbench.png)

## 60-second judge quickstart

1. Open the workbench. With no API key it runs in clearly stamped amber **DRY-RUN MODE**; with `FIREWORKS_API_KEY` it runs live.
2. Click **`Tool Calling · 25`** in the sidebar or pastel quick-suite cards — one click selects the suite and starts streaming verification into the matrix wall.
3. Click any red **BLOCKED** tile or amber **ESCALATED TO CLAUDE** tile to open the side-by-side baseline/candidate receipt and exact Tier 1–3 diffs.
4. Select **Live Race** in the command box, keep the prefilled schema prompt and click the blue run arrow to compare measured TTFT, latency, tok/s and deterministic verdicts against a live Claude baseline.
5. Open **Live Shadow Proxy**, click **Fire Live Shadow Request**, and watch the Claude primary response return before asynchronous open/Auto receipts arrive over SSE.
6. Open **Export & Proof Certificate** to inspect the certificate and generated artifacts, then download `cutoverproof-bundle.zip`.

Local start:

```bash
npm ci
npm run dev
# open http://127.0.0.1:3000
```

For live mode create `.env.local` from `.env.example` and set server-only `FIREWORKS_API_KEY`, optional `ANTHROPIC_API_KEY`, `FIREWORKS_ACCOUNT_ID` and `CUTOVER_SHADOW_KEY`. Never prefix provider keys with `NEXT_PUBLIC_`.

## Measured live benchmark

Final live run: `2026-12-20T03:19:26.450Z` → `2026-12-20T03:20:14.591Z` UTC, 60 synthetic reference traces per configuration through Fireworks Nexus. Raw evidence: [`benchmarks/latest-run.json`](benchmarks/latest-run.json). Full methodology and failure examples: [`BENCHMARKS.md`](BENCHMARKS.md).

| Configuration | Parity `VERIFIED_SAFE` (MEASURED) | Escalated proven (MEASURED) | Blocked (MEASURED) | Unverifiable (MEASURED) | p50 / p95 latency (MEASURED) | Output throughput (MEASURED) | Actual served Open / Claude (MEASURED) | Run cost vs 100%-Claude (ESTIMATED) |
| - | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fireworks Ultra-Fast Open Only | 63.33% | 0.00% | 31.67% | 5.00% | 1,099 / 2,288 ms | 2,242 tok/s | 57 / 0 | $0.0073 vs $0.2365 — **96.93% savings** |
| Hybrid Open + Claude Escalation | 63.33% | 30.00% | 1.67% | 5.00% | 1,389 / 4,064 ms | 813 tok/s | 57 / 19 | $0.0544 vs $0.2300 — **76.36% savings** |
| Nexus Auto (`model: "auto"`) | 75.00% | 0.00% | 21.67% | 3.33% | 1,042 / 3,685 ms | 990 tok/s | 38 / 17 | $0.0568 vs $0.2097 — **72.92% savings** on 55 completed traces |

*Table values are rounded for readability. Full raw precision lives in [`BENCHMARKS.md`](BENCHMARKS.md) and [`benchmarks/latest-run.json`](benchmarks/latest-run.json).*

**What the run showed:** open-only was cheapest but failed 19 deterministic checks. Hybrid escalated 19 failures to Claude Opus 5.5, repaired 18 of 19, kept 1 safely blocked, and certified 56/60 traces (93.33% `VERIFIED_SAFE` or `ESCALATED_PROVEN`). Nexus Auto mixed five actual served models; 5 of 60 Auto requests hit the 30-second timeout and are preserved as `BLOCKED`, not hidden. Dollar values are list-price estimates from measured tokens, not invoices. See [`LIMITATIONS.md`](LIMITATIONS.md) for the boundaries of these claims.

## How it works

```mermaid
flowchart LR
    subgraph Inputs
        D[3 synthetic suites · 60 traces]
        U[JSONL / JSON upload<br/>native · OpenAI · Langfuse · Helicone]
        P[Shadow Proxy live traffic]
    end

    subgraph Engine[Fireworks Nexus inference engine]
        O[Fireworks open-weight<br/>DeepSeek / GLM]
        A[Nexus Auto · model: auto]
        C[Claude via Nexus<br/>explicit model + provider key]
    end

    subgraph Verify[Deterministic verifier · no black-box judge]
        T1[Tier 1 · strict JSON / Schema / SLA]
        T2[Tier 2 · tool AST / safety caps]
        T3[Tier 3 · grounding / arithmetic]
        T4[Tier 4 · structural clusters]
        T1 --> T2 --> T3 --> T4
    end

    D --> O
    D --> A
    U --> O
    P --> C
    C -->|primary response · zero added wait| Client[OpenAI-compatible client]
    C -.->|async mirror + live baseline| A
    C -.->|async mirror + live baseline| O
    O --> Verify
    A --> Verify
    C --> Verify
    Verify -->|only failing verifiable traces| C
    Verify --> SSE[SSE receipts & live workbench]
    Verify --> Compiler[Artifact compiler]
    Compiler --> Zip[certificate.json · nexus-policy.json<br/>cutover-middleware.ts · litellm-router.yaml<br/>cutover-regression.test.ts · ZIP]
    Compiler --> Export[POST /api/export]
```

### Deterministic verification only

- **Tier 1:** strict JSON extraction (duplicate keys, lossy numbers and trailing content rejected), Draft 2020-12 schema validation, structural key/type/nullability parity, `finish_reason` truncation rejection, numeric invariants and optional measured latency SLA.
- **Tier 2:** exact tool-name parity, key-order-insensitive argument AST comparison with optional float tolerance, fail-closed destructive-call checks and cumulative refund caps.
- **Tier 3:** cited `ORD-*`, `INV-*`, `TKT-*`, email and URL grounding; verbatim quote checks; exact-decimal line-item sums, counts and quantities.
- **Tier 4:** deterministic structural clustering and conservative routing recommendation (`Fast Open`, `Escalate to Claude`, `Pin Baseline`, `Human Review`).
- **Subjective guard:** creative/open-ended traces are always `UNVERIFIABLE_SUBJECTIVE`, never green.

Claude escalation is only `ESCALATED_PROVEN` when a separate Claude replay passes the exact same verifier. If it fails, the trace is `BLOCKED_PIN_BASELINE`.

## Product surface

- **Notion-style workspace shell:** warm off-white sidebar, centered white canvas, rounded command box, pastel-capped quick-suite cards, hairline-bordered content cards and a Notion Side-Peek receipt drawer. The sidebar collapses to a slide-over drawer on mobile.
- **Nexus HUD:** live/dry-run status, actual served Open vs Closed split, measured tok/s, measured p50/p95 speedup when a live Claude baseline exists, estimated list-price cost and a 100K → 20M requests/month projection slider labeled `ESTIMATED FROM MEASURED RUN RATES`.
- **Replay & Verify:** one-click trace-suite shortcuts, JSONL/JSON upload, Open+Claude vs Nexus Auto routing controls, streaming matrix wall with amber repair pulses, side-by-side receipt drawer, cluster table and the Live Claude vs Nexus Race prompt integrated into the command box.
- **Live Shadow Proxy:** OpenAI-compatible ingress at `/api/proxy/v1/chat/completions`; streams Claude primary first, then verifies Fireworks open and Nexus Auto mirrors asynchronously and publishes sanitized receipts over SSE.
- **Export & Proof Certificate:** SHA-256 certificate card, syntax-highlighted artifact previews, production ZIP download and Fireworks Usage Savings card.

## API routes

| Route | Purpose |
| - | - |
| `POST /api/replay` | Validated SSE replay stream: `run_start`, `trace_result`, `escalation_result`, `run_complete`, `error`. |
| `POST /api/live-race` | Three-arm live custom prompt race with measured telemetry and deterministic verdicts. |
| `POST /api/export` | ZIP of the five compiled artifacts (`cutoverproof-bundle.zip`). |
| `GET /api/savings` | Live Fireworks `usageSavings:query` adapter, graceful when unconfigured. |
| `GET /api/health` | Safe configuration booleans and dataset metadata. |
| `POST /api/proxy/v1/chat/completions` | Shadow Proxy primary + asynchronous verification. |
| `GET /api/shadow/events`, `GET /api/shadow/stream` | Recent receipts JSON and SSE receipt stream. |

## Reproduce

```bash
npm ci
npm run typecheck
npm test                    # offline, no provider calls
npm run proof:export        # compile latest benchmark artifacts, then run tsc + vitest in a temp directory
npm run build
```

Live benchmark — spends real API budget, writes raw measured JSON and never falls back to simulation:

```bash
FIREWORKS_API_KEY=... npm run benchmark
```

PowerShell:

```powershell
$env:FIREWORKS_API_KEY = "..."
npm run benchmark
```

Optional `ANTHROPIC_API_KEY` supplies `x-anthropic-api-key` on Auto and Claude calls; otherwise Nexus uses the account-level Anthropic Provider Key. Budget approximately `$0.10–$0.25` at list prices; this run's three estimated configuration costs totaled `$0.11840304`. Provider invoices may differ.

## Deploy

- **Docker:** multi-stage Node 22 Alpine image using Next.js `output: "standalone"`.
- **Fly.io:** [`fly.toml`](fly.toml) keeps one Machine warm, disables short proxy idle timeouts (`idle_timeout = 600`) and relies on 15-second SSE keepalives.
- **Secrets:** inject required server credentials with `fly secrets set FIREWORKS_API_KEY=... FIREWORKS_ACCOUNT_ID=... CUTOVER_SHADOW_KEY=...`; never commit them. `ANTHROPIC_API_KEY` is optional when Claude is already connected as a Nexus console Provider Key; only add it with `fly secrets set ANTHROPIC_API_KEY=...` when you want request-level Anthropic credentials. Optional `CUTOVER_SHADOW_CLAUDE_MODEL`.
- **CI:** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs `npm ci`, typecheck, offline tests, the export-executability proof and production build on Node 22.

## Documentation

- [`BENCHMARKS.md`](BENCHMARKS.md) — exact live results, model mix, concrete failures caught and reproduction cost.
- [`LIMITATIONS.md`](LIMITATIONS.md) — subjective outputs, empirical parity vs formal proof, ephemeral shadow buffer and other honest limits.
- [`BUILD-LOG.md`](BUILD-LOG.md) — how Codex and Fireworks Nexus open + closed models were used across phases.
- [`docs/cutoverproof-verifier.md`](docs/cutoverproof-verifier.md) — deterministic verifier contract.
- [`docs/cutoverproof-engine.md`](docs/cutoverproof-engine.md) — streaming inference, pricing and savings.
- [`docs/cutoverproof-replay-artifacts.md`](docs/cutoverproof-replay-artifacts.md) — datasets, compiler and Shadow Proxy.
- [`docs/cutoverproof-workbench.md`](docs/cutoverproof-workbench.md) — UI routes, metric labeling and deployment security notes.
- [`LICENSE`](LICENSE) — MIT.
