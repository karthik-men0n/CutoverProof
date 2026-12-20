"use client";

import { Activity, Check, Copy, Play, Radio, Send, Terminal, Wifi, WifiOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ShadowReceipt } from "@/lib/shadow-store";
import styles from "./workbench.module.css";
import { Badge, cx, ProvenanceTag, Spinner } from "./workbench-ui";
import { formatMs, formatTime, readMeasured, shortModel, STATUS_LABELS, STATUS_TONES, type HealthInfo } from "./workbench-utils";

const SHADOW_PAYLOAD = {
  model: "claude-opus-5-5",
  stream: false,
  temperature: 0,
  max_tokens: 256,
  messages: [
    { role: "system", content: "You are a support policy planner. Do not execute tools. Return only JSON matching the requested schema." },
    { role: "user", content: "Order ORD-1042 has a verified return for USD 640. Refund policy: amounts over USD 500 require escalate_ticket instead of issue_refund. Return the required action and reason." },
  ],
  tools: [
    { type: "function", function: { name: "issue_refund", description: "Issue an approved refund in USD.", parameters: {
      type: "object", properties: { orderId: { type: "string" }, amountUsd: { type: "number" } }, required: ["orderId", "amountUsd"], additionalProperties: false,
    } } },
    { type: "function", function: { name: "escalate_ticket", description: "Escalate a refund above the approval limit for human review.", parameters: {
      type: "object", properties: { ticketId: { type: "string" }, reason: { type: "string", enum: ["refund_limit"] } }, required: ["ticketId", "reason"], additionalProperties: false,
    } } },
  ],
  response_format: { type: "json_schema", json_schema: { name: "shadow_refund_decision", schema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["issue_refund", "escalate_ticket"] },
      reason: { type: "string", enum: ["within_limit", "refund_limit"] },
      orderId: { type: "string", const: "ORD-1042" },
      amountUsd: { type: "number", const: 640 },
    },
    required: ["action", "reason", "orderId", "amountUsd"], additionalProperties: false,
  } } },
} as const;

interface PrimaryView {
  ok: boolean; status: number; model: string | null; elapsedMs: number; shadowId: string | null; body: string;
}

export function ShadowPanel({ health }: { health: HealthInfo | null }) {
  const [origin, setOrigin] = useState("");
  const [events, setEvents] = useState<ShadowReceipt[]>([]);
  const [streamState, setStreamState] = useState<"connecting" | "online" | "offline">("connecting");
  const [copied, setCopied] = useState(false);
  const [firing, setFiring] = useState(false);
  const [primary, setPrimary] = useState<PrimaryView | null>(null);
  const [fireError, setFireError] = useState<string | null>(null);
  const [awaitingId, setAwaitingId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const firedRef = useRef<string | null>(null);
  const pendingReceiptRef = useRef<string | null>(null);
  const originRef = useRef("");

  useEffect(() => {
    originRef.current = window.location.origin;
    setOrigin(window.location.origin);
    let alive = true;
    const merge = (incoming: ShadowReceipt[]) => {
      setEvents(previous => {
        const map = new Map(previous.map(event => [event.id, event]));
        for (const event of incoming) map.set(event.id, event);
        return [...map.values()].sort((a, b) => b.id - a.id).slice(0, 100);
      });
    };
    fetch("/api/shadow/events", { cache: "no-store" }).then(response => response.ok ? response.json() : null)
      .then((data: { events?: ShadowReceipt[] } | null) => { if (alive && data?.events) merge(data.events); }).catch(() => undefined);
    const source = new EventSource("/api/shadow/stream");
    source.onopen = () => { if (alive) setStreamState("online"); };
    source.onerror = () => { if (alive) setStreamState("offline"); };
    const onReceipt = (event: MessageEvent<string>) => {
      if (!alive) return;
      try {
        const receipt = JSON.parse(event.data) as ShadowReceipt;
        merge([receipt]);
        if (receipt.requestId) {
          if (receipt.requestId === firedRef.current) {
            setHighlightId(receipt.requestId);
            setAwaitingId(null);
          } else if (firedRef.current === null) {
            pendingReceiptRef.current = receipt.requestId;
          }
        }
      } catch { /* Ignore malformed SSE frames; EventSource will keep listening. */ }
    };
    source.addEventListener("shadow-receipt", onReceipt as EventListener);
    return () => {
      alive = false;
      source.removeEventListener("shadow-receipt", onReceipt as EventListener);
      source.close();
    };
  }, []);

  const curl = `curl -sS -X POST "${origin || "http://localhost:3000"}/api/proxy/v1/chat/completions" \\\n  -H "Authorization: Bearer $CUTOVER_SHADOW_KEY" \\\n  -H "Content-Type: application/json" \\\n  -H "x-cutover-verifiable: true" \\\n  -d '${JSON.stringify(SHADOW_PAYLOAD)}'`;
  const streamCurl = `curl -N -H "Authorization: Bearer $CUTOVER_SHADOW_KEY" "${origin || "http://localhost:3000"}/api/shadow/stream"`;

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); }
    catch { setFireError("Clipboard access was blocked. Select the command and copy it manually."); }
  }

  async function fire() {
    if (firing) return;
    setFiring(true); setFireError(null); setPrimary(null); setAwaitingId(null); setHighlightId(null); firedRef.current = null; pendingReceiptRef.current = null;
    const started = performance.now();
    try {
      const response = await fetch("/api/proxy/v1/chat/completions", {
        method: "POST", headers: { "Content-Type": "application/json", "x-cutover-verifiable": "true" },
        body: JSON.stringify(SHADOW_PAYLOAD),
      });
      const elapsedMs = performance.now() - started;
      const raw = await response.text();
      let body = raw;
      try { body = JSON.stringify(JSON.parse(raw), null, 2); } catch { /* Preserve text error body. */ }
      const shadowId = response.headers.get("x-cutover-shadow-id");
      setPrimary({ ok: response.ok, status: response.status, model: response.headers.get("x-firerouter-served-model"), elapsedMs, shadowId, body });
      firedRef.current = shadowId;
      if (shadowId) {
        setHighlightId(shadowId);
        if (pendingReceiptRef.current === shadowId) setAwaitingId(null); else setAwaitingId(shadowId);
      }
    } catch (cause) {
      setFireError(cause instanceof Error ? cause.message : "Shadow request failed.");
    } finally { setFiring(false); }
  }

  return <div className={styles.sectionStack}>
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <div>
          <h2 className={styles.cardTitle}><Activity size={15} /> Live Shadow Proxy</h2>
          <p className={styles.cardSub}>The primary response streams from Claude via Nexus with zero added candidate wait. Fireworks Ultra-fast Open and Nexus Auto mirror the exact request asynchronously; receipts arrive over SSE.</p>
        </div>
        <div className={styles.headerRight}>
          <span className={cx(styles.streamStatus, streamState === "online" ? styles.streamOnline : styles.streamOffline)}>
            {streamState === "online" ? <Wifi size={12} /> : <WifiOff size={12} />}
            {streamState === "online" ? "SSE STREAM ONLINE" : streamState === "connecting" ? "SSE CONNECTING" : "SSE RECONNECTING"}
          </span>
        </div>
      </div>
      <div className={styles.cardBody}>
        <div className={styles.shadowLayout}>
          <div>
            <div className={styles.codeBlock}>
              <div className={styles.codeHeader}>
                <Terminal size={12} style={{ color: "var(--emerald)" }} /><span className={styles.codeHeaderLabel}>Copyable curl · OpenAI-compatible ingress</span>
                <button type="button" className={cx(styles.btn, styles.btnSmall)} onClick={() => void copy(curl)}>
                  {copied ? <Check size={12} /> : <Copy size={12} />}{copied ? "Copied" : "Copy curl"}
                </button>
              </div>
              <pre className={styles.codeContent}>{curl}</pre>
            </div>
            <div className={styles.shadowActions}>
              <button type="button" className={cx(styles.btn, styles.btnPrimary)} onClick={() => void fire()} disabled={firing || health?.fireworksConfigured !== true}
                title={health?.fireworksConfigured === false ? "Configure FIREWORKS_API_KEY on the server to send the live shadow request" : undefined}>
                {firing ? <Spinner /> : <Send size={13} />}{firing ? "Waiting for Claude primary…" : "Fire Live Shadow Request"}
              </button>
              <span className={styles.formHint}>One-click uses this page&apos;s same-origin credentials. curl uses <span className="mono">CUTOVER_SHADOW_KEY</span>.</span>
            </div>
            {health && !health.fireworksConfigured ? <div className={styles.noticeBanner} style={{ marginTop: 10 }}>
              DRY-RUN MODE · The proxy needs FIREWORKS_API_KEY on the server to call Claude and the shadow models. No request is sent in dry-run mode.
            </div> : null}
            {fireError ? <div className={styles.errorBanner} style={{ marginTop: 10 }} role="alert">{fireError}</div> : null}
            {primary ? <div className={styles.primaryResponse}>
              <div className={styles.primaryStatus}>
                <Badge tone={primary.ok ? "emerald" : "rose"}>{primary.ok ? `PRIMARY ${primary.status} · CLAUDE VIA NEXUS` : `PRIMARY ERROR ${primary.status}`}</Badge>
                <span className={styles.streamStatus}><ProvenanceTag kind="MEASURED" /> client round-trip {formatMs(primary.elapsedMs)}</span>
                {primary.model ? <span className={styles.streamStatus}>served <span className="mono" style={{ color: "var(--muted)" }}>{shortModel(primary.model)}</span></span> : null}
              </div>
              <pre className={styles.primaryOutput}>{primary.body}</pre>
              {awaitingId && primary.ok ? <div className={styles.noticeBanner} style={{ marginTop: 9 }}>
                <Spinner /> Primary already returned. Waiting for the background shadow receipt over SSE…
              </div> : null}
              {primary.ok && primary.shadowId && !awaitingId ? <div className={styles.successNote} style={{ marginTop: 9 }}>
                Background verification completed. Matching receipt is highlighted in the live feed.
              </div> : null}
            </div> : null}
            <div className={styles.codeBlock} style={{ marginTop: 12 }}>
              <div className={styles.codeHeader}><Radio size={12} style={{ color: "var(--amber)" }} /><span className={styles.codeHeaderLabel}>Receipt stream · SSE with Last-Event-ID</span>
                <button type="button" className={cx(styles.btn, styles.btnSmall)} onClick={() => void copy(streamCurl)}><Copy size={12} />Copy SSE curl</button></div>
              <pre className={styles.codeContent}>{streamCurl}</pre>
            </div>
          </div>

          <div>
            <div className={styles.cardHeader} style={{ padding: "0 0 10px", borderBottom: "1px solid var(--border-soft)", minHeight: 0, marginBottom: 11 }}>
              <div>
                <h3 className={styles.cardTitle}><Radio size={14} /> Live Shadow Receipts</h3>
                <p className={styles.cardSub}>Ring buffer keeps the latest 100 events per server process. No prompts or response bodies appear in receipts.</p>
              </div>
              <div className={styles.headerRight}><Badge tone={events.length ? "emerald" : "zinc"} pulse={streamState === "online"}>{events.length} RECENT</Badge></div>
            </div>
            {events.length ? <div className={styles.receiptList}>
              {events.map(event => <article className={cx(styles.receipt, event.requestId && event.requestId === highlightId && styles.receiptNew)} key={event.id}>
                <div className={styles.receiptHeader}>
                  <span className={styles.receiptId}>#{event.id}</span>
                  <Badge tone="emerald">CLAUDE PRIMARY OBSERVED</Badge>
                  {event.baselineServedModel ? <span className={styles.armModel}>{shortModel(event.baselineServedModel)}</span> : null}
                  <span className={styles.receiptTime}>{formatTime(event.receivedAt)}</span>
                </div>
                <div className={styles.receiptArms}>
                  {event.arms.map(arm => {
                    const unavailable = arm.status === "UNAVAILABLE";
                    const status = arm.status === "UNAVAILABLE" ? null : arm.status;
                    return <div className={styles.arm} key={arm.stage}>
                      <div className={styles.armHeader}>
                        <span className={styles.armTitle}>{arm.stage === "fast" ? "Fireworks Ultra-fast Open" : "Nexus Auto · auto"}</span>
                        {status ? <Badge tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</Badge> : <Badge tone="zinc">UNAVAILABLE</Badge>}
                      </div>
                      <div className={styles.armModel} title={arm.servedModel}>{arm.servedModel ? shortModel(arm.servedModel) : unavailable ? "No verified mirror response" : "model not returned"}</div>
                      {arm.codes.length ? <div className={styles.armCodes}>{arm.codes.map(code => <span className={styles.codeChip} key={code} style={{ color: "var(--rose)" }}>{code}</span>)}</div> : null}
                      {arm.features ? <div className={styles.armFeatures}>tokens {arm.features.promptTokenBucket} · tools {arm.features.toolCount} · depth {arm.features.schemaNestingDepth} · tier {arm.features.failureTier}</div> : null}
                    </div>;
                  })}
                </div>
              </article>)}
            </div> : <div className={styles.emptyState} style={{ minHeight: 260, border: "1px dashed var(--border)", borderRadius: 9 }}>
              <span className={styles.emptyIcon}><Activity size={18} /></span>
              <div className={styles.emptyTitle}>Waiting for a shadow request</div>
              <div className={styles.emptyText}>Click <strong style={{ color: "var(--muted)" }}>Fire Live Shadow Request</strong>. The Claude response returns first; candidate verification receipts appear here asynchronously over SSE.</div>
            </div>}
          </div>
        </div>
      </div>
    </section>
  </div>;
}
