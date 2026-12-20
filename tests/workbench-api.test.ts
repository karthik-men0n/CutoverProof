import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as exportPost } from "@/app/api/export/route";
import { GET as healthGet } from "@/app/api/health/route";
import { POST as liveRacePost } from "@/app/api/live-race/route";
import { POST as replayPost } from "@/app/api/replay/route";
import { GET as savingsGet } from "@/app/api/savings/route";
import { ARTIFACT_NAMES } from "@/lib/compiler";
import { DATASETS } from "@/lib/datasets";
import { shadowAuthorized } from "@/lib/shadow-proxy";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const SYNTHETIC_FIREWORKS_CREDENTIAL = "synthetic-fireworks-credential";
const SYNTHETIC_ANTHROPIC_CREDENTIAL = "synthetic-anthropic-credential";

function sse(text: string) {
  return text.replace(/\r\n/g, "\n").split("\n\n").filter(Boolean).map(block => {
    let event = "message", data = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    return { event, data: JSON.parse(data) as Record<string, unknown> };
  });
}

function liveSse(model: string, output: string, id: string) {
  const encoder = new TextEncoder();
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => JSON.stringify({
    id, model, choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const events = [
    chunk({ role: "assistant" }), chunk({ content: output }), chunk({}, "stop"),
    JSON.stringify({ id, model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 10 } } }),
    "[DONE]",
  ];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(`data: ${event}\n\n`));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream", "x-firerouter-served-model": model } });
}

describe("workbench API routes", () => {
  it("reports health and dataset metadata without leaking credentials", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", SYNTHETIC_FIREWORKS_CREDENTIAL);
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const body = await healthGet().json();
    expect(body).toMatchObject({ ok: true, fireworksConfigured: true, anthropicHeaderConfigured: false });
    expect(body.datasets).toHaveLength(3);
    expect(body.datasets.map((entry: { traceCount: number }) => entry.traceCount)).toEqual([25, 20, 15]);
    expect(JSON.stringify(body)).not.toContain(SYNTHETIC_FIREWORKS_CREDENTIAL);
  });

  it("streams a complete dry-run replay with trace_result and run_complete events but no simulated artifacts", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "");
    const traces = [...DATASETS[0].traces.slice(0, 2)];
    const response = await replayPost(new Request("http://localhost/api/replay", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customTraces: traces, mode: "open_with_claude_escalation", concurrency: 2 }),
    }));
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const events = sse(await response.text());
    expect(events.map(entry => entry.event)).toEqual(expect.arrayContaining(["run_start", "trace_result", "run_complete"]));
    expect(events.some(entry => entry.event === "error")).toBe(false);
    const start = events.find(entry => entry.event === "run_start")!.data;
    expect(start).toMatchObject({ executionMode: "DRY_RUN_SIMULATED", traceCount: 2 });
    expect(events.filter(entry => entry.event === "trace_result")).toHaveLength(2);
    const complete = events.find(entry => entry.event === "run_complete")!.data;
    expect(complete).toMatchObject({ executionMode: "DRY_RUN_SIMULATED", artifacts: null });
    expect((complete.result as { results: unknown[] }).results).toHaveLength(2);
    expect((complete.clusters as unknown[]).length).toBeGreaterThan(0);
  });

  it("emits an SSE error event for invalid replay configuration", async () => {
    const response = await replayPost(new Request("http://localhost/api/replay", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ datasetId: "not-a-dataset" }),
    }));
    expect(response.status).toBe(400);
    const events = sse(await response.text());
    expect(events[0]).toMatchObject({ event: "error", data: { message: "Unknown datasetId." } });
  });

  it("returns graceful live-race dry-run verdicts and never reports them as live", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "");
    const response = await liveRacePost(new Request("http://localhost/api/live-race", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Return JSON for ORD-42.", systemPrompt: "Return JSON only.", expectedSchema: { type: "object" } }),
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, mode: "live_custom_prompt", executionMode: "DRY_RUN_SIMULATED" });
    expect(body.fastVerdict.status).toBe("BLOCKED_PIN_BASELINE");
    expect(body.autoVerdict.status).toBe("BLOCKED_PIN_BASELINE");
    expect(body.fast.servedModel).toBeUndefined();
  });

  it("streams a live Stage 1 failure, a proven Claude escalation, and compiled artifacts", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", SYNTHETIC_FIREWORKS_CREDENTIAL);
    vi.stubEnv("ANTHROPIC_API_KEY", SYNTHETIC_ANTHROPIC_CREDENTIAL);
    const trace = DATASETS[1].traces[0];
    const broken = JSON.parse(trace.baseline.output) as { total: number };
    broken.total += 1;
    const models: string[] = [];
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { model: string };
      models.push(request.model);
      if (request.model === "accounts/fireworks/models/deepseek-v4p1-flash-1214") {
        return liveSse("deepseek-v4p1-flash-1214", JSON.stringify(broken), "live-open-fail");
      }
      return liveSse("claude-opus-5-5", trace.baseline.output, "live-claude-fix");
    });
    vi.stubGlobal("fetch", mockFetch);
    const response = await replayPost(new Request("http://localhost/api/replay", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customTraces: [trace], mode: "open_with_claude_escalation", concurrency: 1 }),
    }));
    const events = sse(await response.text());
    expect(events.map(entry => entry.event)).toEqual(["run_start", "trace_result", "escalation_result", "run_complete"]);
    expect(events[1].data).toMatchObject({ preliminary: true, verdict: { status: "BLOCKED_PIN_BASELINE" } });
    expect(events[2].data).toMatchObject({
      verdict: { status: "ESCALATED_PROVEN", escalationDiffs: [] },
      result: { executionMode: "LIVE", servedModel: "claude-opus-5-5" },
      costSummary: { provenance: "ESTIMATED", complete: true },
    });
    expect(events[3].data.artifacts).toMatchObject({ "certificate.json": expect.any(String), "cutover-middleware.ts": expect.any(String) });
    expect(models).toEqual(["accounts/fireworks/models/deepseek-v4p1-flash-1214", "claude-opus-5-5"]);
    expect(JSON.stringify(events)).not.toContain(SYNTHETIC_FIREWORKS_CREDENTIAL);
    expect(JSON.stringify(events)).not.toContain(SYNTHETIC_ANTHROPIC_CREDENTIAL);
  });

  it("zips only the five named artifacts and returns graceful savings status when unconfigured", async () => {
    const artifacts = Object.fromEntries(ARTIFACT_NAMES.map(name => [name, `fixture ${name}\n`]));
    const response = await exportPost(new Request("http://localhost/api/export", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ artifacts }),
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain("cutoverproof-bundle.zip");
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(files)).toEqual([...ARTIFACT_NAMES]);
    expect(strFromU8(files["nexus-policy.json"])).toBe(artifacts["nexus-policy.json"]);
    vi.stubEnv("FIREWORKS_API_KEY", "");
    vi.stubEnv("FIREWORKS_ACCOUNT_ID", "");
    const savings = await (await savingsGet()).json();
    expect(savings).toMatchObject({ available: false });
  });

  it("permits same-origin browser UI requests to the shadow routes without exposing the shared key", () => {
    expect(shadowAuthorized(new Request("http://localhost/api/proxy/v1/chat/completions", {
      method: "POST", headers: { origin: "http://localhost", "sec-fetch-site": "same-origin" },
    }))).toBe(true);
    expect(shadowAuthorized(new Request("http://localhost/api/shadow/stream", {
      method: "GET", headers: { "sec-fetch-site": "same-origin" },
    }))).toBe(true);
    expect(shadowAuthorized(new Request("http://localhost/api/proxy/v1/chat/completions", {
      method: "POST", headers: { referer: "http://localhost/", "sec-fetch-site": "same-origin" },
    }))).toBe(true);
    expect(shadowAuthorized(new Request("http://localhost/api/proxy/v1/chat/completions", {
      method: "POST", headers: { origin: "https://evil.example", "sec-fetch-site": "same-origin" },
    }))).toBe(false);
  });
});
