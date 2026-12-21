"use client";

import { Activity, ArrowUpRight, Braces, Clock3, Database, Layers3, MessagesSquare } from "lucide-react";
import { useState } from "react";
import styles from "./workbench.module.css";
import { cx, ProvenanceTag, SUITE_DEFINITIONS } from "./workbench-ui";
import {
  formatCompact, formatMs, formatNumber, formatUsd, type HealthInfo, type HudSnapshot,
} from "./workbench-utils";

const SUITE_ICONS = [Database, Braces, MessagesSquare] as const;
const BAND_CLASSES = ["suiteBandCream", "suiteBandSage", "suiteBandBlush"] as const;

export function NexusHud({ health, hud, activeDataset, onSelectSuite }: {
  health: HealthInfo | null; hud: HudSnapshot; activeDataset: string | null; onSelectSuite: (datasetId: string) => void;
}) {
  const [monthlyRequests, setMonthlyRequests] = useState(1_000_000);
  const mode = hud.executionMode ?? (health ? (health.fireworksConfigured ? "LIVE" : "DRY_RUN_SIMULATED") : null);
  const known = hud.openWeight + hud.closedClaude + hud.closedOther;
  const openPercent = known > 0 ? (hud.openWeight / known) * 100 : null;
  const claudePercent = known > 0 ? (hud.closedClaude / known) * 100 : null;
  const otherPercent = known > 0 ? (hud.closedOther / known) * 100 : null;
  const projected = hud.projectionCostUsd === null ? null : hud.projectionCostUsd * monthlyRequests;
  const projectedBaseline = hud.projectionBaselineUsd === null ? null : hud.projectionBaselineUsd * monthlyRequests;

  return <section className={styles.quickArea} aria-label="Trace suites and live Nexus telemetry">
    <div className={styles.quickSectionHead}>
      <div className={styles.quickSectionTitle}><Clock3 size={14} />Trace suites</div>
      <span className={styles.eyebrow}>One-click replay</span>
    </div>
    <div className={styles.suiteGrid}>
      {SUITE_DEFINITIONS.map((suite, index) => {
        const Icon = SUITE_ICONS[index];
        return <button type="button" key={suite.id} className={cx(styles.suiteCard, activeDataset === suite.id && styles.suiteCardActive)}
          onClick={() => onSelectSuite(suite.id)} aria-label={`Replay ${suite.label}`}>
          <span className={cx(styles.suiteBand, styles[BAND_CLASSES[index]])} />
          <span className={styles.suiteIcon}><Icon size={15} /></span>
          <span className={styles.suiteTitle}>{suite.title}</span>
          <span className={styles.suiteCount}>{suite.count} traces · {suite.description}</span>
          <span className={styles.suiteAction}>Replay suite <ArrowUpRight size={11} /></span>
        </button>;
      })}
      <article className={cx(styles.suiteCard, styles.suiteTelemetryCard)}>
        <span className={cx(styles.suiteBand, styles.suiteBandSky)} />
        <span className={styles.suiteIcon}><Activity size={15} /></span>
        <span className={styles.suiteTitle}>Live Nexus telemetry</span>
        <span className={styles.suiteCount}>
          {mode === "LIVE" ? "Live responses flowing" : mode === "DRY_RUN_SIMULATED" ? "Dry-run · no served models" : "Awaiting a measured run"}
        </span>
        <span className={styles.suiteAction}>{health ? `${health.datasets.length} suites loaded` : "Checking health"}</span>
      </article>
    </div>

    <div className={cx(styles.quickSectionHead, styles.telemetryHeading)}>
      <div className={styles.quickSectionTitle}><Layers3 size={14} />Live Nexus telemetry</div>
      <span className={styles.eyebrow}>MEASURED + ESTIMATED provenance</span>
    </div>
    <div className={styles.telemetryCard}>
      <div className={styles.hudSplitCard}>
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
      <div className={styles.hudMetrics}>
        <div className={styles.metricCell}>
          <div className={styles.metricHead}><span className={styles.metricLabel}>Live Throughput</span><ProvenanceTag kind="MEASURED" /></div>
          <div className={styles.metricValue}>{formatNumber(hud.throughput, 1)}<small>tok/s</small></div>
          <div className={styles.metricSub} title="Completion tokens divided by total generation time after TTFT">tokens ÷ generation time</div>
        </div>

        <div className={styles.metricCell}>
          <div className={styles.metricHead}><span className={styles.metricLabel}>p50/p95 Latency</span><ProvenanceTag kind="MEASURED" /></div>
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
          <div className={styles.metricHead}><span className={styles.metricLabel}>Monthly Spend</span><ProvenanceTag kind="ESTIMATED" /></div>
          <div className={styles.projectionTop}>
            <span className={styles.projectionValue}>{formatUsd(projected)}<span className={styles.dim}> /mo</span></span>
            <span className="mono" style={{ fontSize: 10, color: "var(--muted)" }}>{formatCompact(monthlyRequests)} req/mo</span>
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
  </section>;
}
