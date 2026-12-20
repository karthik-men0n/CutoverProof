import { runParallelReplay } from "@/lib/fireworks";
import { jsonError, readJsonBody } from "@/lib/sse";
import { parseTools } from "@/lib/trace-parser";
import type { FunctionToolDefinition, JsonObject } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function POST(request: Request) {
  let body: unknown;
  try { body = await readJsonBody(request, 512 * 1024); }
  catch (error) { return jsonError(error instanceof Error ? error.message : "Invalid request.", 400); }
  if (!isObject(body) || typeof body.prompt !== "string" || !body.prompt.trim() || body.prompt.length > 20_000) {
    return jsonError("prompt must be a non-empty string of at most 20000 characters.", 400);
  }
  if (body.systemPrompt !== undefined && body.systemPrompt !== null &&
      (typeof body.systemPrompt !== "string" || body.systemPrompt.length > 20_000)) {
    return jsonError("systemPrompt must be a string of at most 20000 characters.", 400);
  }
  let schema: JsonObject | boolean | undefined;
  if (body.expectedSchema !== undefined && body.expectedSchema !== null) {
    if ((typeof body.expectedSchema !== "object" && typeof body.expectedSchema !== "boolean") ||
        Array.isArray(body.expectedSchema) || JSON.stringify(body.expectedSchema).length > 100_000) {
      return jsonError("expectedSchema must be a JSON Schema object or boolean.", 400);
    }
    schema = body.expectedSchema as JsonObject | boolean;
  }
  let tools: FunctionToolDefinition[] | undefined;
  if (body.tools !== undefined && body.tools !== null) {
    if (!Array.isArray(body.tools) || body.tools.length > 32) return jsonError("tools must contain at most 32 function definitions.", 400);
    try { tools = parseTools(body.tools); } catch { return jsonError("tools contains an invalid function definition.", 400); }
  }
  let maxTokens: number | undefined;
  if (body.maxTokens !== undefined && body.maxTokens !== null) {
    if (typeof body.maxTokens !== "number" || !Number.isSafeInteger(body.maxTokens) || body.maxTokens < 1 || body.maxTokens > 8192) {
      return jsonError("maxTokens must be an integer between 1 and 8192.", 400);
    }
    maxTokens = body.maxTokens;
  }
  try {
    const result = await runParallelReplay({
      mode: "live_custom_prompt", prompt: body.prompt,
      ...(typeof body.systemPrompt === "string" && body.systemPrompt.trim() ? { systemPrompt: body.systemPrompt } : {}),
      ...(schema === undefined ? {} : { schema }), ...(tools === undefined ? {} : { tools }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    });
    return Response.json({
      ok: true, mode: result.mode, executionMode: result.executionMode, dryRunReason: result.dryRunReason ?? null,
      baseline: result.baseline, fast: result.fast, auto: result.auto,
      fastVerdict: result.fastVerdict, autoVerdict: result.autoVerdict,
      errors: result.errors ?? null, servedModelMix: result.servedModelMix,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return jsonError("Live race could not be completed.", 502);
  }
}
