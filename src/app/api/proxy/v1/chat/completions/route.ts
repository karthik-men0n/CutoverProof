import { after } from "next/server";
import { proxyChatCompletion } from "@/lib/shadow-proxy";

export const runtime = "nodejs";
export const maxDuration = 60;

export function POST(request: Request) {
  return proxyChatCompletion(request, after);
}
