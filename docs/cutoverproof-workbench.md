# CutoverProof workbench

The root route `/` is the live workbench. It is a client console over server-only API routes; no provider credential is placed in a client bundle.

## Routes

| Route | Contract |
| - | - |
| `POST /api/replay` | Accepts `datasetId` or `customTraces`, `mode`, `fastModel`, `escalationModel`, `concurrency` (1–32) and optional `latencySlaMs`. Streams named SSE events `run_start`, `trace_result`, `escalation_result`, `run_complete`, `error`. Live runs compile the five artifacts; dry runs return `artifacts: null`. |
| `POST /api/live-race` | Accepts `prompt`, optional `systemPrompt`, `expectedSchema`, `tools`, `maxTokens`. Runs the three arms in parallel through Nexus and returns measured telemetry, estimated list-price costs and deterministic verdicts. |
| `POST /api/export` | Accepts `{ artifacts }` with exactly the five named compiler outputs and returns `cutoverproof-bundle.zip`. Provider credentials are rejected. |
| `GET /api/savings` | Calls the Fireworks Usage Savings adapter and always returns a JSON status; unavailable configuration or upstream errors do not throw. |
| `GET /api/health` | Returns configuration booleans and dataset metadata only. |
| `POST /api/proxy/v1/chat/completions` | Same-origin browser UI or `Authorization: Bearer $CUTOVER_SHADOW_KEY`. Streams the Claude primary response and mirrors asynchronously. |
| `GET /api/shadow/events`, `GET /api/shadow/stream` | Recent receipt snapshot and SSE stream. Same-origin GET is allowed for the UI; external clients use `CUTOVER_SHADOW_KEY`. |

## Metric labeling

- **MEASURED:** actual served models, TTFT, total latency, throughput, token counts, candidate p50/p95, live Claude baseline latency and measured speedup. Missing values stay absent.
- **ESTIMATED:** list-price run cost from measured tokens and dated reference rates, the 100%-Claude comparison, and the monthly slider projection (explicitly labeled “ESTIMATED FROM MEASURED RUN RATES”). These are not provider invoices.
- **DRY-RUN:** without `FIREWORKS_API_KEY` or when explicitly requested through the engine, results carry `DRY_RUN_SIMULATED`. Replay tiles copy recorded baselines only; no actual model, latency, tokens or cost is invented. Simulated runs do not compile production artifacts. The proxy does not send live requests without a key.

The synthetic reference datasets have no recorded Claude latency. A replay therefore shows measured candidate latency but marks baseline speedup unavailable; a live race supplies a measured Claude baseline for the HUD snapshot. Costs remain estimated list-price math.

## Shadow Proxy browser path

The one-click shadow button calls the same-origin proxy without shipping `CUTOVER_SHADOW_KEY` to JavaScript. The server accepts same-origin browser requests when `Sec-Fetch-Site: same-origin` matches the request host and origin/referrer. This is a browser isolation check, not user authentication; deploy behind your own access control before exposing real provider spend publicly. External curl clients must send the shared bearer credential. The Shadow UI also requires `x-cutover-verifiable: true` and a schema or tool-only contract before it can certify a mirror response.
