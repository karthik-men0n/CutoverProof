<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## CutoverProof — non-negotiable rules

1. **ZERO FABRICATED NUMBERS:** Never invent latency, tok/s, token counts, costs, or model names. Every metric in code, UI, and docs must be explicitly labeled `MEASURED` (from actual API responses) or `ESTIMATED` (extrapolated from the user volume slider). Keep unavailable metrics absent. Test fixtures are synthetic inputs, never telemetry.
2. **DETERMINISTIC VERIFICATION ONLY:** Automated pass/fail uses deterministic code (JSON Schema, tool-call AST, grounding/ID verification, numeric invariants). Subjective or creative prompts MUST be classified `UNVERIFIABLE_SUBJECTIVE` and never auto-certified green.
3. **FIREWORKS NEXUS API CONTRACT:** Always send requests to `https://api.fireworks.ai/inference/v1/chat/completions` with `model: "auto"` (never the deprecated `firerouter` ID). Always record the actual served model from the `x-firerouter-served-model` header or `response.model`.
4. **SECURITY:** Never expose `FIREWORKS_API_KEY` or `ANTHROPIC_API_KEY` to client bundles, logs, exports, or git. Keep `.env.local` ignored.
5. **QUALITY GATE:** Every turn ends with `npm run typecheck` and `npm test` passing 100%.

## Target layout

```text
src/
  lib/
    types.ts
    verifier/
      schema.ts
      tools.ts
      grounding.ts
      cluster.ts
      index.ts
    pricing.ts
    fireworks.ts
    savings.ts
    datasets/
    trace-parser.ts
    compiler.ts
  app/api/
  components/
```
