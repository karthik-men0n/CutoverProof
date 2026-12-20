import { shadowAuthorized, shadowError } from "@/lib/shadow-proxy";
import { shadowStore, type ShadowReceipt } from "@/lib/shadow-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function GET(request: Request) {
  if (!shadowAuthorized(request)) return shadowError("Unauthorized.", 401);
  if (request.signal.aborted) return shadowError("Request canceled.", 400);
  const encoder = new TextEncoder();
  const rawLast = request.headers.get("last-event-id");
  let end = () => {};
  let subscribed = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let ping: ReturnType<typeof setInterval> | undefined;
      let lifetime: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe: (() => void) | undefined;
      end = () => {
        if (closed) return;
        closed = true;
        clearTimeout(lifetime);
        clearInterval(ping);
        unsubscribe?.();
        request.signal.removeEventListener("abort", end);
        try { controller.close(); } catch { /* Client already disconnected. */ }
      };
      const send = (data: string) => {
        if (closed) return;
        if ((controller.desiredSize ?? 0) <= 0) { end(); return; }
        controller.enqueue(encoder.encode(data));
      };
      const receipt = (event: ShadowReceipt) => send(`id: ${event.id}\nevent: shadow-receipt\ndata: ${JSON.stringify(event)}\n\n`);
      unsubscribe = shadowStore.subscribe(receipt);
      if (!unsubscribe) { end(); return; }
      subscribed = true;
      send(": connected\n\n");
      if (rawLast && /^\d+$/.test(rawLast)) shadowStore.recent(Number(rawLast)).forEach(receipt);
      ping = setInterval(() => send(": keepalive\n\n"), 15_000);
      lifetime = setTimeout(end, 55_000);
      request.signal.addEventListener("abort", end, { once: true });
    },
    cancel() { end(); },
  }, { highWaterMark: 110 });
  if (!subscribed) return shadowError("Too many shadow subscribers.", 503);
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no",
  } });
}
