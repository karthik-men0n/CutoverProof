# CutoverProof verifier foundation

Run `npm run typecheck` and `npm test`. The verifier is offline: it neither sends provider requests nor executes candidate tool calls.

## Replay contract

- Construct a `TraceRecord` from the recorded input and baseline response. Mark creative or subjective traces `verifiable: false`; they never receive a passing verdict. Mark a trace verifiable only if the configured checks actually cover its production contract.
- JSON is the default format. Provide a trusted Draft 2020-12 JSON Schema when you need enums or rules not inferable from an observed baseline. An observed string alone cannot define an enum. Use explicit numeric invariants for business rules that cannot be derived from line items. `exact_text` and `tool_calls` are opt-in formats.
- Treat schemas, approval lists, refund caps, numeric invariants, and the baseline tool plan as trusted configuration. Apply input validation and limits in the ingestion layer before calling the typed verifier. Supply the exact names of application-specific destructive tools in `destructiveTools`. Use a single trusted amount unit for `issue_refund`; the verifier does not convert currencies.
- Grounding checks recognized reference patterns and verbatim quotes. Arithmetic checks conventional `items`, `lineItems`, and `line_items` objects and their reported totals and counts. These checks do not establish that arbitrary natural-language claims are true or that an internally consistent invoice matches external records.
- `verifyTrace(trace, candidate, escalation?)` accepts an optional separately captured Anthropic replay. It must carry its provider response ID and actual served model, and it must pass the same checks before receiving `ESCALATED_PROVEN`. Preserve missing telemetry as missing; latency gating requires a `MEASURED` value.
- `clusterTraces` groups observed verdicts by structural features and the earliest failed tier. Mixed groups take the more conservative action. These are replay cohorts, not pre-inference routing rules: the failure tier is known only after verification.

Provider integrations, replay ingestion, policy compilation, regression-suite export, and certificate generation are outside this foundation. The policy and certificate currently exist as types only.
