# Limitations and Honest Claims

CutoverProof is designed to produce evidence, not certainty beyond what deterministic checks can support. These limits are part of the product contract.

## 1. Subjective or creative output cannot be proven equivalent

`UNVERIFIABLE_SUBJECTIVE` is a terminal classification, never a passing grade. Tone, apologies, naming, storytelling, persuasion and other open-ended qualities have no complete machine-checkable specification. Even an LLM judge would add another probabilistic model rather than a proof.

The three `ops-creative-*` traces in `mixed-ops-triage.json` are marked `verifiable: false`. Open Only and Hybrid skip them for certification and report `UNVERIFIABLE_SUBJECTIVE`. Nexus Auto may still serve them for routing telemetry, but the verifier never turns them green. In the live benchmark, two creative prompts returned unverifiable verdicts and one timed out under Auto; neither outcome is evidence of semantic equivalence.

For subjective workloads, keep a human editorial review path or pin the existing baseline. Do not treat a CutoverProof certificate as approval of creative quality.

## 2. Trace-set parity is empirical evidence, not formal proof

Passing the deterministic verifier proves that candidate responses satisfied the configured contracts for the recorded traffic in this run:

- JSON structure and JSON Schema rules;
- exact tool names, normalized argument equality and destructive-tool guards;
- grounded identifiers and verbatim quotes;
- line-item arithmetic and numeric invariants;
- no truncation and, when configured, a measured latency gate.

It does **not** prove that the system will remain equivalent under future distribution shift, new tool combinations, prompt injection styles, schema changes, longer contexts, different locales or provider model updates. The benchmark is a single live run with 60 synthetic reference traces and changing routing; p50, p95, timeouts and parity will vary on rerun.

The generated middleware therefore routes only exact replay request fingerprints. Unseen requests, changed prompts, unsupported content shapes and streaming requests fall back to the Claude baseline instead of extrapolating from a structurally similar cluster. Cluster fingerprints are useful reporting cohorts, not a pre-inference proof of safety. A production rollout should expand the trace set, pin model versions where possible, monitor drift and keep a fast rollback.

## 3. Shadow Proxy storage is process-local and ephemeral

The Shadow Proxy ring buffer holds at most 100 receipts in memory and uses an in-process `EventEmitter` for SSE. Receipts and subscribers disappear on restart and are not shared across multiple Fly Machines or serverless instances. A client connected to one instance will not see receipts produced on another.

This is appropriate for a short cutover window, a single-machine demo, or a controlled shadow evaluation. It is not durable audit storage. Before sustained production use, back the receipt store and pub/sub with shared external infrastructure such as Redis, Postgres or a streaming log, and add retention, access control and redaction policy.

The browser one-click path relies on same-origin browser checks (`Sec-Fetch-Site` plus matching origin/referrer) so the shared key never enters client JavaScript. That is browser isolation, not user authentication. Put real access control in front of any public deployment that can spend provider credentials.

## 4. Costs are list-price estimates, not invoices

Fireworks chat responses provide token usage, not an invoice amount. CutoverProof labels every dollar figure `ESTIMATED`: measured tokens are multiplied by dated public list rates. The estimates exclude negotiated discounts, credits, taxes, subscription allowances and provider billing adjustments.

Nexus Auto may return Ultra-fast Preview or other open-weight variants, and closed-model turns can bill through a provider account or subscription. The benchmark's Auto cost covers only the 55 traces that returned usage; five timed out and are marked incomplete for cost evidence. The 100%-Claude comparison prices each completed primary request's measured tokens at Claude Opus 5.5 reference rates; it was not a separate fourth Claude-only run. Check provider billing for authoritative spend.

## 5. Verification is deterministic but deliberately narrow

- The verifier does not execute tools or side effects. It compares observed tool calls with the baseline and rejects unsafe deviations.
- The contract, schema, approval list, refund cap and baseline are trusted inputs. A wrong or incomplete contract can certify the wrong behavior.
- Grounding checks recognize documented ID patterns, emails, URLs and quoted spans. They do not establish arbitrary factual truth.
- Arithmetic checks cover conventional line-item arrays and numeric invariants. They are not a general accounting engine.
- Text-only message content is supported by the importer and proxy capture. Images, audio, arbitrary binary tool results and provider-specific reasoning blocks are outside this scope.
- Live requests are nondeterministic. Tool selection and formatting can change between runs; the live benchmark captured this directly in the differing open-model outcomes between configurations.

## 6. Reference data and benchmark scope

The three built-in suites are synthetic reference traces designed to exercise deterministic edge cases. Their recorded Claude baselines are authored reference outputs and their baseline latency and cost fields are intentionally `null`; they are not captured customer production telemetry. The live benchmark calls the models against those inputs, but the 60-trace result should be treated as a reproducible engineering evaluation, not a claim about every customer workload.

See [BENCHMARKS.md](BENCHMARKS.md) for the exact single-run evidence and [BUILD-LOG.md](BUILD-LOG.md) for how the system was assembled.
