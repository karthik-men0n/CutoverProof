import { afterEach, expect, it, vi } from "vitest";
import { proxyChatCompletion, SHADOW_OPEN_MODEL } from "../src/lib/shadow-proxy";
import { shadowStore, ShadowStore } from "../src/lib/shadow-store";

afterEach(() => vi.unstubAllEnvs());

it("returns the untouched primary SSE before running mirrors, then publishes sanitized parity receipts", async () => {
  vi.stubEnv("CUTOVER_SHADOW_KEY", "shadow-test-key");
  vi.stubEnv("FIREWORKS_API_KEY", "fireworks-test-key");
  vi.stubEnv("ANTHROPIC_API_KEY", "anthropic-test-key");
  vi.stubEnv("CUTOVER_SHADOW_CLAUDE_MODEL", "claude-opus-5-5");
  const payload = {
    model: "claude-opus-5-5", stream: true, temperature: 0,
    messages: [{ role: "user", content: "private request fixture" }],
    response_format: { type: "json_schema", json_schema: { name: "answer",
      schema: { type: "object", properties: { answer: { const: "yes" } }, required: ["answer"] } } },
  };
  const calls: { body: typeof payload; headers: Headers }[] = [];
  const demoStream = (model: string, answer: string) =>
    `data: ${JSON.stringify({ id: "fixture-response", model, choices: [{ delta: { content: JSON.stringify({ answer }) }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  const mockFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as typeof payload;
    calls.push({ body, headers: new Headers(init?.headers) });
    return new Response(demoStream(body.model === "auto" ? "glm-5p3-flash" : body.model, body.model === SHADOW_OPEN_MODEL ? "no" : "yes"),
      { headers: { "Content-Type": "text/event-stream" } });
  };
  const jobs: Array<() => Promise<void>> = [];
  const response = await proxyChatCompletion(new Request("http://fixture.local", {
    method: "POST", headers: { Authorization: "Bearer shadow-test-key", "x-cutover-verifiable": "true" }, body: JSON.stringify(payload),
  }), fn => { jobs.push(fn); }, mockFetch);
  expect(calls).toHaveLength(1);
  expect(await response.text()).toBe(demoStream("claude-opus-5-5", "yes"));
  expect(jobs).toHaveLength(1);
  await jobs[0]();
  expect(calls.map(call => call.body.model)).toEqual(["claude-opus-5-5", SHADOW_OPEN_MODEL, "auto"]);
  for (const call of calls) expect({ ...call.body, model: payload.model }).toEqual(payload);
  expect(calls.map(call => call.headers.get("x-anthropic-api-key"))).toEqual(["anthropic-test-key", null, "anthropic-test-key"]);
  const receipt = shadowStore.recent().at(-1);
  expect(receipt?.arms).toMatchObject([
    { stage: "fast", status: "BLOCKED_PIN_BASELINE", codes: ["SCHEMA_VIOLATION"] },
    { stage: "auto", status: "VERIFIED_SAFE", codes: [] },
  ]);
  expect(JSON.stringify(receipt)).not.toMatch(/private request fixture|test-key/);
});

it("rejects unauthorized ingress without forwarding credentials or sending requests", async () => {
  vi.stubEnv("CUTOVER_SHADOW_KEY", "shadow-test-key");
  const call = vi.fn<typeof fetch>();
  const response = await proxyChatCompletion(new Request("http://fixture.local", { method: "POST" }), () => {}, call);
  expect(response.status).toBe(401);
  expect(call).not.toHaveBeenCalled();
});

it("surfaces a primary 429 as readable JSON without scheduling mirrors or leaking provider bodies", async () => {
  vi.stubEnv("CUTOVER_SHADOW_KEY", "shadow-test-key");
  vi.stubEnv("FIREWORKS_API_KEY", "synthetic-fireworks-credential");
  const jobs: Array<() => Promise<void>> = [];
  const call = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ error: "provider-secret-detail" }), {
    status: 429, headers: { "Content-Type": "application/json" },
  }));
  const response = await proxyChatCompletion(new Request("http://fixture.local/api/proxy/v1/chat/completions", {
    method: "POST", headers: { Authorization: "Bearer shadow-test-key", "Content-Type": "application/json" },
    body: JSON.stringify({ model: "claude-opus-5-5", messages: [{ role: "user", content: "fixture" }] }),
  }), job => { jobs.push(job); }, call);
  expect(response.status).toBe(429);
  expect(await response.json()).toEqual({ error: { message: "Primary provider rejected the request.", type: "invalid_request_error" } });
  expect(jobs).toHaveLength(0);
  expect(call).toHaveBeenCalledTimes(1);
});

it("keeps only the last 100 shadow receipts and unsubscribes listeners", () => {
  const store = new ShadowStore();
  expect(store.recent()).toEqual([]);
  expect(store.recent(42)).toEqual([]);
  const seen = vi.fn();
  const unsubscribe = store.subscribe(seen);
  for (let i = 0; i < 104; i++) store.push({ executionMode: "LIVE", receivedAt: "2026-12-20T00:00:00.000Z", arms: [] });
  expect(store.recent()).toHaveLength(100);
  expect(store.recent()[0].id).toBe(5);
  expect(store.recent(103).map(event => event.id)).toEqual([104]);
  unsubscribe?.();
  store.push({ executionMode: "LIVE", receivedAt: "2026-12-20T00:00:00.000Z", arms: [] });
  expect(seen).toHaveBeenCalledTimes(104);
});
