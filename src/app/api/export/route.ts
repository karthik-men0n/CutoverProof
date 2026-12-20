import { ARTIFACT_NAMES, createExportZip, type CutoverArtifacts } from "@/lib/compiler";
import { jsonError, readJsonBody } from "@/lib/sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: unknown;
  try { body = await readJsonBody(request, 16 * 1024 * 1024); }
  catch (error) { return jsonError(error instanceof Error ? error.message : "Invalid request.", 400); }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return jsonError("Expected compiled artifacts.", 400);
  const source = "artifacts" in body && body.artifacts !== null && typeof body.artifacts === "object" && !Array.isArray(body.artifacts)
    ? body.artifacts as Record<string, unknown> : body as Record<string, unknown>;
  const artifacts: Partial<Record<(typeof ARTIFACT_NAMES)[number], string>> = {};
  let size = 0;
  for (const name of ARTIFACT_NAMES) {
    const value = source[name];
    if (typeof value !== "string") return jsonError(`Missing compiled artifact: ${name}.`, 400);
    size += Buffer.byteLength(value, "utf8");
    if (size > 12 * 1024 * 1024) return jsonError("Compiled artifacts exceed the export limit.", 413);
    artifacts[name] = value;
  }
  const secrets = [process.env.FIREWORKS_API_KEY, process.env.ANTHROPIC_API_KEY].filter((key): key is string => !!key?.trim());
  if (Object.values(artifacts).some(value => secrets.some(key => value!.includes(key.trim())) ||
      /\b(?:sk-ant-[a-z0-9_-]{12,}|fw_[a-z0-9_-]{16,})\b/i.test(value!))) {
    return jsonError("Artifacts appear to contain provider credentials; remove them before export.", 400);
  }
  const zip = createExportZip(artifacts as CutoverArtifacts);
  const bytes = Buffer.from(zip);
  return new Response(bytes, { headers: {
    "Content-Type": "application/zip",
    "Content-Disposition": 'attachment; filename="cutoverproof-bundle.zip"',
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "no-store",
  } });
}
