import { DATASETS } from "@/lib/datasets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({
    ok: true,
    fireworksConfigured: Boolean(process.env.FIREWORKS_API_KEY?.trim()),
    anthropicHeaderConfigured: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
    datasets: DATASETS.map(dataset => ({
      id: dataset.id, title: dataset.title, traceCount: dataset.traceCount, contentHash: dataset.contentHash,
    })),
  }, { headers: { "Cache-Control": "no-store" } });
}
