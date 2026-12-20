import { shadowAuthorized, shadowError } from "@/lib/shadow-proxy";
import { shadowStore } from "@/lib/shadow-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  if (!shadowAuthorized(request)) return shadowError("Unauthorized.", 401);
  return Response.json({ events: shadowStore.recent() }, { headers: { "Cache-Control": "no-store" } });
}
