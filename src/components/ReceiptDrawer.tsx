"use client";

import { CheckCircle2, Coins, FileJson, Gauge, GitCompareArrows, MessageSquare, ShieldAlert, Wrench, X } from "lucide-react";
import { useEffect } from "react";
import type { CandidateRunResult, VerificationDiff } from "@/lib/types";
import styles from "./workbench.module.css";
import { Badge, ProvenanceTag, cx } from "./workbench-ui";
import {
  formatMs, formatNumber, formatUsd, readMeasured, shortModel, STATUS_LABELS, STATUS_TONES, type TraceTileState,
} from "./workbench-utils";

function DiffTable({ diffs }: { diffs: readonly VerificationDiff[] }) {
  if (!diffs.length) return <div className={styles.diffEmpty}>No deterministic diffs.</div>;
  return <div className={styles.diffTable}>
    {diffs.map((diff, index) => <div className={styles.diffRow} key={`${diff.tier}-${diff.code}-${diff.path}-${index}`}>
      <span className={styles.diffTier}>Tier {diff.tier}</span>
      <span className={styles.diffCode}>{diff.code}</span>
      <span className={styles.diffPath} title={diff.path || "/"}>{diff.path || "/"}</span>
      <span className={styles.diffMessage}>{diff.message}</span>
    </div>)}
  </div>;
}

function outputText(run: CandidateRunResult): string {
  if (run.output.trim()) return run.output;
  if (run.toolCalls.length) return JSON.stringify(run.toolCalls, null, 2);
  return "(empty output)";
}

export function ReceiptDrawer({ tile, onClose }: { tile: TraceTileState | null; onClose: () => void }) {
  useEffect(() => {
    if (!tile) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tile, onClose]);
  if (!tile) return null;
  const trace = tile.trace;
  const verdict = tile.verdict;
  const baseline = trace?.baseline;
  const finalRun = tile.stage2 ?? tile.stage1;
  const stage1 = tile.stage1;
  const status = verdict?.status;
  const executed = [tile.stage1, tile.stage2].filter((run): run is NonNullable<typeof run> => !!run);
  const fallbackActual = executed.length && executed.every(run => run.estimatedCost) ? executed.reduce((sum, run) => sum + run.estimatedCost!.totalCostUsd, 0) : null;
  const actualCost = tile.costSummary?.actualTotalCostUsd ?? fallbackActual ?? finalRun?.estimatedCost?.totalCostUsd ?? null;
  const claudeCost = tile.costSummary?.claudeBaselineTotalCostUsd ?? stage1?.claudeBaselineEstimate?.totalCostUsd ?? finalRun?.claudeBaselineEstimate?.totalCostUsd ?? null;
  const delta = actualCost !== null && claudeCost !== null ? claudeCost - actualCost : null;

  return <div className={styles.drawerBackdrop} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <aside className={styles.drawer} role="dialog" aria-modal="true" aria-label={`Receipt for ${tile.traceId}`}>
      <div className={styles.drawerHeader}>
        <div style={{ minWidth: 0 }}>
          <h2 className={styles.drawerTitle}>{tile.traceId}</h2>
          <div className={styles.drawerSub}>
            <span>{trace?.taskType ?? "trace"}</span>
            {status ? <Badge tone={STATUS_TONES[status]} pulse={status === "ESCALATED_PROVEN"}>{STATUS_LABELS[status]}</Badge> : <Badge tone="zinc">QUEUED</Badge>}
            {finalRun?.servedModel ? <span className="mono">{shortModel(finalRun.servedModel)}</span> : null}
            {tile.stage2 ? <span className={styles.tileEscalated} style={{ color: "var(--amber)", fontSize: 10 }}>Stage 2 · Claude via Nexus</span> : null}
          </div>
        </div>
        <button type="button" className={cx(styles.btn, styles.btnGhost, styles.drawerClose)} onClick={onClose} aria-label="Close receipt"><X size={16} /></button>
      </div>
      <div className={styles.drawerBody}>
        <section aria-label="Receipt properties">
          <div className={styles.propertyTable}>
            <div className={styles.propertyRow}>
              <div className={styles.propertyKey}>Status</div>
              <div className={styles.propertyValue}>
                {status ? <Badge tone={STATUS_TONES[status]} pulse={status === "ESCALATED_PROVEN"}>{STATUS_LABELS[status]}</Badge> : <Badge tone="zinc">QUEUED</Badge>}
                {tile.stage2 ? <span className={styles.tileEscalated}>Stage 2 · Claude via Nexus</span> : null}
              </div>
            </div>
            <div className={styles.propertyRow}>
              <div className={styles.propertyKey}>Served model</div>
              <div className={styles.propertyValue}>
                {finalRun?.servedModel ? <><span className="mono">{shortModel(finalRun.servedModel)}</span><ProvenanceTag kind="MEASURED" /></> : <span className={styles.dim}>Not captured</span>}
              </div>
            </div>
            <div className={styles.propertyRow}>
              <div className={styles.propertyKey}>TTFT</div>
              <div className={styles.propertyValue}>
                {finalRun?.executionMode === "LIVE" ? <><span className="mono">{formatMs(readMeasured(finalRun.metrics?.ttftMs))}</span><ProvenanceTag kind="MEASURED" /></> : <span className={styles.dim}>Not captured</span>}
              </div>
            </div>
            <div className={styles.propertyRow}>
              <div className={styles.propertyKey}>Latency</div>
              <div className={styles.propertyValue}>
                {finalRun?.executionMode === "LIVE" ? <><span className="mono">{formatMs(readMeasured(finalRun.metrics?.totalLatencyMs ?? finalRun.metrics?.latencyMs))}</span><ProvenanceTag kind="MEASURED" /></> : <span className={styles.dim}>Not captured</span>}
              </div>
            </div>
            <div className={styles.propertyRow}>
              <div className={styles.propertyKey}>Cost</div>
              <div className={styles.propertyValue}>
                {actualCost !== null ? <><span className="mono">{formatUsd(actualCost)}</span><ProvenanceTag kind="ESTIMATED" /></> : <span className={styles.dim}>Not captured</span>}
              </div>
            </div>
          </div>
        </section>

        <section>
          <h3 className={styles.drawerSectionTitle}><MessageSquare size={12} /> Input messages {trace?.tools?.length ? <span className={styles.dim}>· {trace.tools.length} tools declared</span> : null}</h3>
          {trace?.tools?.length ? <div className={styles.codeChips} style={{ marginBottom: 8 }}>{trace.tools.map(tool => <span className={styles.codeChip} key={tool.function.name}><Wrench size={9} style={{ display: "inline", marginRight: 3 }} />{tool.function.name}</span>)}</div> : null}
          {trace?.messages.length ? <div className={styles.messageList}>
            {trace.messages.map((message, index) => <div className={styles.message} key={`${message.role}-${index}`}>
              <div className={styles.messageRole}>{message.role}{message.name ? ` · ${message.name}` : ""}</div>
              <div className={styles.messageContent}>{message.content || "(empty content)"}</div>
            </div>)}
          </div> : <div className={styles.diffEmpty}>Input messages are not available yet.</div>}
        </section>

        <section>
          <h3 className={styles.drawerSectionTitle}><GitCompareArrows size={12} /> Baseline vs candidate</h3>
          <div className={styles.outputGrid}>
            <div className={styles.outputCard}>
              <div className={styles.outputHeader}>
                <span className={styles.outputHeaderTitle}>BASELINE · CLAUDE REFERENCE</span>
                <span className={styles.dim} style={{ fontSize: 10, marginLeft: "auto" }}>{shortModel(baseline?.servedModel ?? baseline?.requestedModel)}</span>
              </div>
              <pre className={styles.outputPre}>{baseline ? outputText(baseline) : "Baseline unavailable."}</pre>
            </div>
            <div className={styles.outputCard}>
              <div className={styles.outputHeader}>
                <span className={styles.outputHeaderTitle}>{tile.stage2 ? "FINAL CANDIDATE · CLAUDE ESCALATION" : "CANDIDATE · PRIMARY"}</span>
                {finalRun?.servedModel ? <span className={styles.tag} style={{ marginLeft: "auto", color: "var(--muted)" }}>MEASURED MODEL</span> : null}
              </div>
              <pre className={styles.outputPre}>{finalRun ? outputText(finalRun) : verdict?.status === "UNVERIFIABLE_SUBJECTIVE" ? "No candidate inference was run. Subjective traces are never auto-certified." : tile.error ? `Inference failed: ${tile.error.message}` : "Awaiting candidate output…"}</pre>
            </div>
          </div>
          {tile.stage2 && stage1 ? <div className={styles.stageOneFailure} style={{ marginTop: 10 }}>
            <div className={styles.stageOneFailureTitle}>STAGE 1 FAILURE · {shortModel(stage1.servedModel)} · {formatMs(readMeasured(stage1.metrics?.totalLatencyMs ?? stage1.metrics?.latencyMs))}</div>
            <pre className={styles.outputPre} style={{ padding: 0, maxHeight: 140 }}>{outputText(stage1)}</pre>
          </div> : null}
        </section>

        <section>
          <h3 className={styles.drawerSectionTitle}><ShieldAlert size={12} /> Deterministic verification receipt</h3>
          {verdict?.diffs.length ? <>
            <div className={styles.eyebrow} style={{ marginBottom: 6 }}>Primary candidate diffs · Tier 1–3</div>
            <DiffTable diffs={verdict.diffs} />
          </> : null}
          {verdict?.escalationDiffs !== undefined ? <div style={{ marginTop: verdict.diffs.length ? 12 : 0 }}>
            <div className={cx(styles.eyebrow, verdict.status === "ESCALATED_PROVEN" ? styles.costPositive : styles.diffCode)} style={{ marginBottom: 6 }}>
              Claude escalation replay diffs
            </div>
            {verdict.escalationDiffs.length ? <DiffTable diffs={verdict.escalationDiffs} />
              : <div className={styles.diffEmpty}><CheckCircle2 size={13} style={{ display: "inline", marginRight: 6 }} />Escalation passed all deterministic checks. {verdict.diffs.length ? "The primary failure above is why this trace was routed to Claude." : ""}</div>}
          </div> : null}
          {!verdict?.diffs.length && verdict?.escalationDiffs === undefined ? <div className={cx(styles.diffEmpty, status === "UNVERIFIABLE_SUBJECTIVE" && styles.savingsUnavailable)}>
            {status === "UNVERIFIABLE_SUBJECTIVE" ? "UNVERIFIABLE_SUBJECTIVE · This prompt has no deterministic contract, so no green verdict is allowed." : "No deterministic diffs. Every configured Tier 1–3 check passed."}
          </div> : null}
          {verdict?.reasons.length ? <div className={styles.muted} style={{ fontSize: 11, marginTop: 8, lineHeight: 1.6 }}>{verdict.reasons.join(" · ")}</div> : null}
        </section>

        <section>
          <h3 className={styles.drawerSectionTitle}><Gauge size={12} /> Candidate telemetry</h3>
          {finalRun ? finalRun.executionMode === "LIVE" ? <>
            <div className={styles.telemetryGrid}>
              <div className={styles.telemetryItem}>
                <div className={styles.telemetryLabel}>Served model <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.telemetryValue}>{finalRun.servedModel ?? "not returned"}</div>
                <div className={styles.telemetrySub}>{finalRun.modelFamily.replaceAll("_", " ")} · {finalRun.executionMode === "LIVE" ? "LIVE response" : "DRY-RUN simulated"}</div>
              </div>
              <div className={styles.telemetryItem}>
                <div className={styles.telemetryLabel}>TTFT <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.telemetryValue}>{formatMs(readMeasured(finalRun.metrics?.ttftMs))}</div>
                <div className={styles.telemetrySub}>first non-empty content/tool delta</div>
              </div>
              <div className={styles.telemetryItem}>
                <div className={styles.telemetryLabel}>Total latency <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.telemetryValue}>{formatMs(readMeasured(finalRun.metrics?.totalLatencyMs ?? finalRun.metrics?.latencyMs))}</div>
                <div className={styles.telemetrySub}>request start → stream end</div>
              </div>
              <div className={styles.telemetryItem}>
                <div className={styles.telemetryLabel}>Output speed <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.telemetryValue}>{formatNumber(readMeasured(finalRun.metrics?.outputTokensPerSec), 1)} <span className={styles.dim} style={{ fontSize: 9 }}>tok/s</span></div>
                <div className={styles.telemetrySub}>completion ÷ generation time</div>
              </div>
              <div className={styles.telemetryItem}>
                <div className={styles.telemetryLabel}>Prompt tokens <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.telemetryValue}>{readMeasured(finalRun.metrics?.promptTokens)?.toLocaleString("en-US") ?? "—"}</div>
                <div className={styles.telemetrySub}>reported by provider usage</div>
              </div>
              <div className={styles.telemetryItem}>
                <div className={styles.telemetryLabel}>Completion tokens <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.telemetryValue}>{readMeasured(finalRun.metrics?.completionTokens)?.toLocaleString("en-US") ?? "—"}</div>
                <div className={styles.telemetrySub}>reported by provider usage</div>
              </div>
              <div className={styles.telemetryItem}>
                <div className={styles.telemetryLabel}>Cached input tokens <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.telemetryValue}>{readMeasured(finalRun.metrics?.cachedTokens)?.toLocaleString("en-US") ?? "—"}</div>
                <div className={styles.telemetrySub}>absent when provider omits it</div>
              </div>
              <div className={styles.telemetryItem}>
                <div className={styles.telemetryLabel}>Finish reason <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.telemetryValue}>{finalRun.finishReason ?? "—"}</div>
                <div className={styles.telemetrySub}>truncation is rejected at Tier 1</div>
              </div>
            </div>
            <div style={{ marginTop: 10 }}>
              <div className={styles.drawerSectionTitle} style={{ marginBottom: 6 }}><Coins size={12} /> Exact cost comparison <ProvenanceTag kind="ESTIMATED" /></div>
              <div className={styles.costCompare}>
                <div className={styles.costBox}><div className={styles.costBoxLabel}>Actual run cost</div><div className={styles.costBoxValue}>{formatUsd(actualCost)}</div><div className={styles.telemetrySub}>{tile.costSummary ? "all executed stages" : "final candidate"} · list-price estimate</div></div>
                <div className={styles.costBox}><div className={styles.costBoxLabel}>100%-Claude baseline</div><div className={styles.costBoxValue}>{formatUsd(claudeCost)}</div><div className={styles.telemetrySub}>same measured tokens at Claude reference</div></div>
                <div className={styles.costBox}><div className={styles.costBoxLabel}>Savings vs Claude</div><div className={cx(styles.costBoxValue, delta !== null && (delta >= 0 ? styles.costPositive : styles.costNegative))}>{formatUsd(delta)}</div><div className={styles.telemetrySub}>{delta !== null && delta < 0 ? "escalation costs more on this trace" : "baseline minus actual"}</div></div>
              </div>
              {tile.costSummary && !tile.costSummary.complete ? <div className={styles.noticeBanner} style={{ marginTop: 8 }}>Cost evidence is partial because a provider omitted token usage.</div> : null}
            </div>
          </> : <div className={styles.noticeBanner}>DRY-RUN_SIMULATED · No live telemetry, served model, token usage or cost was captured. Simulated output is copied from the recorded baseline and is not certified as a live result.</div>
            : <div className={styles.diffEmpty}>No candidate telemetry. This trace was not sent for inference.</div>}
        </section>

        {trace?.groundingContext ? <section>
          <h3 className={styles.drawerSectionTitle}><FileJson size={12} /> Trusted grounding context</h3>
          <pre className={styles.outputPre} style={{ border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface-subtle)" }}>{trace.groundingContext}</pre>
        </section> : null}
      </div>
    </aside>
  </div>;
}
