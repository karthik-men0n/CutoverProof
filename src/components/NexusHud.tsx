"use client";

import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import styles from "./workbench.module.css";
import { cx, ProvenanceTag } from "./workbench-ui";
import {
  formatCompact, formatMs, formatNumber, formatUsd, type HealthInfo, type HudSnapshot,
} from "./workbench-utils";

export function NexusHud({ health, hud }: { health: HealthInfo | null; hud: HudSnapshot }) {
  const [monthlyRequests, setMonthlyRequests] = useState(1_000_000);
  const mode = hud.executionMode ?? (health ? (health.fireworksConfigured ? "LIVE" : "DRY_RUN_SIMULATED") : null);
  const known = hud.openWeight + hud.closedClaude + hud.closedOther;
  const openPercent = known > 0 ? (hud.openWeight / known) * 100 : null;
  const claudePercent = known > 0 ? (hud.closedClaude / known) * 100 : null;
  const otherPercent = known > 0 ? (hud.closedOther / known) * 100 : null;
  const projected = hud.projectionCostUsd === null ? null : hud.projectionCostUsd * monthlyRequests;
  const projectedBaseline = hud.projectionBaselineUsd === null ? null : hud.projectionBaselineUsd * monthlyRequests;

  return <header className={styles.hud}>
    <div className={styles.hudInner}>
      <div className={styles.brandRow}>
        <div className={styles.brand}>
          <span className={styles.brandMark}><ShieldCheck size={17} strokeWidth={2.2} /></span>
          <span className={styles.brandName}>CUTOVERPROOF</span>
          <span className={styles.brandSub}>Deterministic LLM cutover evidence · Open + closed routing</span>
        </div>
        <div className={cx(styles.statusBadge, mode === "LIVE" ? styles.statusLive : mode === "DRY_RUN_SIMULATED" ? styles.statusDry : styles.statusIdle)}
          role="status" aria-live="polite">
          <span className={cx(styles.dot, mode === "LIVE" ? styles.dotPulse : undefined)} />
          {mode === "LIVE" ? "LIVE · FIREWORKS NEXUS (OPEN + CLOSED)" : mode === "DRY_RUN_SIMULATED" ? "DRY-RUN MODE" : "CHECKING NEXUS"}
        </div>
      </div>

      <div className={styles.hudMetrics}>
        <div className={styles.metricCell}>
          <div className={styles.metricHead}><span className={styles.metricLabel}>Open vs Closed · Served Mix</span><ProvenanceTag kind="MEASURED" /></div>
          {known > 0 ? <>
            <div className={styles.splitLabels}>
              <span className={styles.splitOpenText}>{openPercent!.toFixed(0)}% Fireworks Ultra-Fast Open</span>
              <span className={styles.splitClosedText}>{claudePercent!.toFixed(0)}% {hud.closedOther > 0 ? "Closed" : "Claude Escalated"}</span>
            </div>
            <div className={styles.splitTrack} role="img" aria-label={`${openPercent!.toFixed(0)} percent open weight, ${(claudePercent! + otherPercent!).toFixed(0)} percent closed`}>
              <span className={styles.splitOpen} style={{ width: `${openPercent}%` }} />
              <span className={styles.splitClosed} style={{ width: `${claudePercent}%` }} />
              {otherPercent! > 0 ? <span className={styles.splitOther} style={{ width: `${otherPercent}%` }} /> : null}
            </div>
            <div className={styles.metricSub} title="Computed only from actual served-model metadata on completed responses">
              {hud.openWeight} open · {hud.closedClaude} Claude{hud.closedOther ? ` · ${hud.closedOther} other closed` : ""}
              {hud.unknown ? ` · ${hud.unknown} unknown` : ""} · actual <span className="mono">response.model</span>
            </div>
          </> : <>
            <div className={styles.splitTrack}><span className={styles.splitOpen} style={{ width: "0%" }} /></div>
            <div className={styles.splitEmpty}>{hud.executionMode === "DRY_RUN_SIMULATED" ? "Dry-run has no actual served models." : "Awaiting measured responses from a run."}</div>
          </>}
        </div>

        <div className={styles.metricCell}>
          <div className={styles.metricHead}><span className={styles.metricLabel}>Live Throughput</span><ProvenanceTag kind="MEASURED" /></div>
          <div className={styles.metricValue}>{formatNumber(hud.throughput, 1)}<small>tok/s</small></div>
          <div className={styles.metricSub} title="Completion tokens divided by total generation time after TTFT">tokens ÷ generation time</div>
        </div>

        <div className={styles.metricCell}>
          <div className={styles.metricHead}><span className={styles.metricLabel}>Measured Latency · Speedup</span><ProvenanceTag kind="MEASURED" /></div>
          <div className={styles.metricValue}>{formatMs(hud.candidateP50)}<small>p50</small> · {formatMs(hud.candidateP95)}<small>p95</small></div>
          {hud.speedupP50 !== null && hud.speedupP95 !== null
            ? <div className={styles.metricSub}>vs Claude baseline: <strong>{hud.speedupP50.toFixed(2)}× p50 · {hud.speedupP95.toFixed(2)}× p95</strong></div>
            : <div className={cx(styles.metricSub, styles.speedupNa)}>{hud.candidateLatencySamples ? "Claude baseline latency not captured in this run" : "Run a replay or live race to measure latency"}</div>}
        </div>

        <div className={styles.metricCell}>
          <div className={styles.metricHead}><span className={styles.metricLabel}>Run Cost · List-Price</span><ProvenanceTag kind="ESTIMATED" /></div>
          <div className={styles.metricValue}>{formatUsd(hud.runCostUsd)}<small>USD</small></div>
          <div className={styles.metricSub} title="Reference list-price estimate from measured token usage; not a provider invoice">
            {hud.runCostUsd !== null
              ? <>vs {formatUsd(hud.claudeBaselineCostUsd)} all-Claude · list-price{hud.costComplete ? "" : " · partial"}</>
              : "Cost appears after measured token usage arrives"}
          </div>
        </div>

        <div className={styles.metricCell}>
          <div className={styles.metricHead}><span className={styles.metricLabel}>Monthly Spend Projection</span><ProvenanceTag kind="ESTIMATED" /></div>
          <div className={styles.projectionTop}>
            <span className={styles.projectionValue}>{formatUsd(projected)}<span className={styles.dim}> /mo</span></span>
            <span className={styles.mono} style={{ fontSize: 10, color: "var(--muted)" }}>{formatCompact(monthlyRequests)} req/mo</span>
          </div>
          <input className={styles.slider} type="range" min={100_000} max={20_000_000} step={100_000} value={monthlyRequests}
            onChange={event => setMonthlyRequests(Number(event.target.value))} aria-label="Monthly request volume projection" />
          <div className={styles.projectionScale}><span>100K</span><span>20M req/mo</span></div>
          <div className={styles.metricSub} title="Extrapolated from the average estimated reference cost per measured run">
            ESTIMATED FROM MEASURED RUN RATES{projectedBaseline !== null ? ` · 100% Claude ${formatUsd(projectedBaseline)}/mo` : ""}
          </div>
        </div>
      </div>
    </div>
  </header>;
}
