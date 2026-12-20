import { fetchUsageSavings } from "@/lib/savings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await fetchUsageSavings(), { headers: { "Cache-Control": "no-store" } });
}
