"use client";

import { Activity, ArrowUpRight, Clock3, GitBranch, Layers3, ShieldAlert, ShieldCheck } from "lucide-react";
import type { VerdictStatus } from "@/lib/types";
import styles from "./workbench.module.css";
import { Badge, cx } from "./workbench-ui";
import {
  formatMs, readMeasured, shortModel, STATUS_LABELS, STATUS_TONES, type ExecutionMode, type TraceTileState,
} from "./workbench-utils";

const ORDER: VerdictStatus[] = ["VERIFIED_SAFE", "ESCALATED_PROVEN", "BLOCKED_PIN_BASELINE", "UNVERIFIABLE_SUBJECTIVE"];
const COUNT_ICONS = [ShieldCheck, GitBranch, ShieldAlert, Layers3];

export function TraceMatrix({ tiles, selectedId, onSelect, runStatus, executionMode, totalCount }: {
  tiles: TraceTileState[]; selectedId: string | null; onSelect: (traceId: string) => void;
  runStatus: "idle" | "running" | "complete" | "error"; executionMode: ExecutionMode | null; totalCount: number;
}) {
  const counts = Object.fromEntries(ORDER.map(status => [status, tiles.filter(tile => tile.verdict?.status === status).length])) as Record<VerdictStatus, number>;
  const completed = ORDER.reduce((sum, status) => sum + counts[status], 0);
  const progress = totalCount ? Math.round((completed / totalCount) * 100) : 0;

  return <section className={styles.card} aria-labelledby="matrix-title">
    <div className={styles.cardHeader}>
      <div>
        <h2 className={styles.cardTitle} id="matrix-title"><Activity size={15} /> Live Streaming Matrix Wall</h2>
        <p className={styles.cardSub}>Tiles flip as each trace clears deterministic Tier 1–3 checks. Amber pulse = Claude escalation repaired a fast-tier failure.</p>
      </div>
      <div className={styles.headerRight}>
        <div className={styles.matrixSummary}>
          {ORDER.map((status, index) => {
            const Icon = COUNT_ICONS[index];
            return <span className={styles.countChip} key={status} title={STATUS_LABELS[status]}>
              <Icon size={11} />{counts[status]} {STATUS_LABELS[status].toLowerCase()}
            </span>;
          })}
          {totalCount > completed && runStatus === "running" ? <span className={styles.countChip}><Clock3 size={11} />{totalCount - completed} queued</span> : null}
        </div>
      </div>
    </div>
    {runStatus !== "idle" ? <div className={styles.progressTrack} role="progressbar" aria-valuemin={0} aria-valuemax={totalCount || 100} aria-valuenow={completed}>
      <div className={styles.progressBar} style={{ width: `${progress}%` }} />
    </div> : null}
    {tiles.length === 0 ? <div className={styles.emptyState}>
      <span className={styles.emptyIcon}><Activity size={18} /></span>
      <div className={styles.emptyTitle}>No replay stream yet</div>
      <div className={styles.emptyText}>Click a dataset pill above to select it and start streaming. Without <span className="mono">FIREWORKS_API_KEY</span>, the run automatically uses clearly stamped dry-run simulation.</div>
    </div> : <div className={styles.matrixGrid}>
      {tiles.map(tile => {
        const status = tile.verdict?.status;
        const candidate = tile.stage2 ?? tile.stage1;
        const latency = readMeasured(candidate?.metrics?.totalLatencyMs ?? candidate?.metrics?.latencyMs);
        const label = status ? STATUS_LABELS[status] : "QUEUED";
        const tone = status ? STATUS_TONES[status] : "zinc";
        return <button type="button" key={tile.traceId} onClick={() => { if (tile.trace || candidate) onSelect(tile.traceId); }}
          className={cx(styles.tile, !status && styles.tilePending, status === "BLOCKED_PIN_BASELINE" && styles.tileBlocked,
            tile.traceId === selectedId && styles.tileActive, tile.pulse && styles.tilePulse)}
          aria-label={`${tile.traceId}: ${label}${candidate?.servedModel ? `, ${shortModel(candidate.servedModel)}` : ""}${latency !== null ? `, ${formatMs(latency)}` : ""}`}
          title="Open side-by-side diff and receipt">
          {tile.pulse ? <span className={styles.tilePulseMark} /> : null}
          <div className={styles.tileTop}>
            <span className={styles.tileId}>{tile.traceId}</span>
            <Badge tone={tone} pulse={status === "ESCALATED_PROVEN"}>{label}</Badge>
          </div>
          <div className={styles.tileTask}>{tile.trace?.taskType ?? "awaiting trace metadata"}</div>
          <div className={styles.tileModel}>{candidate?.servedModel ? shortModel(candidate.servedModel) : executionMode === "DRY_RUN_SIMULATED" && candidate ? "dry-run · no served model" : status ? "no served model" : "pending…"}</div>
          <div className={styles.tileBottom}>
            <span className={styles.tileLatency}>{formatMs(latency)}</span>
            {status === "ESCALATED_PROVEN" ? <span className={styles.tileEscalated}><GitBranch size={10} />via Claude</span>
              : candidate?.modelFamily === "closed_claude" ? <span className={styles.tileEscalated}><ArrowUpRight size={10} />Claude</span>
                : <span className={styles.dim} style={{ fontSize: 9 }}>{candidate?.executionMode === "LIVE" ? "MEASURED" : candidate ? "SIMULATED" : ""}</span>}
          </div>
        </button>;
      })}
    </div>}
  </section>;
}
