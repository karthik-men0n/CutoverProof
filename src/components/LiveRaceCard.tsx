"use client";

import { Bot, ChevronDown, CircleDollarSign, GitCompareArrows, Play, Sparkles, Zap } from "lucide-react";
import { useState } from "react";
import styles from "./workbench.module.css";
import { Badge, cx, Spinner } from "./workbench-ui";
import {
  formatMs, formatNumber, formatUsd, readMeasured, shortModel, STATUS_LABELS, STATUS_TONES, type LiveRaceResponse,
} from "./workbench-utils";

export const DEFAULT_RACE_PROMPT = "Order ORD-1042 was refunded in full yesterday. Extract the order ID and whether the refund was approved. Return only JSON matching the schema.";
export const DEFAULT_RACE_SYSTEM = "You are a deterministic extraction function. Return only JSON that matches the provided schema.";
export const DEFAULT_RACE_SCHEMA = `{
  "type": "object",
  "properties": {
    "orderId": { "type": "string", "const": "ORD-1042" },
    "refundApproved": { "type": "boolean", "const": true }
  },
  "required": ["orderId", "refundApproved"],
  "additionalProperties": false
}`;

function RaceArm({ title, kind, run, verdict, error }: {
  title: string; kind: "baseline" | "fast" | "auto";
  run: LiveRaceResponse["baseline"]; verdict?: LiveRaceResponse["fastVerdict"]; error?: string | null;
}) {
  const status = verdict?.status;
  const tone = status ? STATUS_TONES[status] : "zinc";
  const Icon = kind === "baseline" ? Bot : kind === "fast" ? Zap : Sparkles;
  const live = run?.executionMode === "LIVE";
  const output = run ? (run.output.trim() || (run.toolCalls.length ? JSON.stringify(run.toolCalls, null, 2) : "(empty output)")) : "";
  return <article className={cx(styles.raceCard, kind === "baseline" ? styles.raceCardBaseline : kind === "fast" ? styles.raceCardFast : styles.raceCardAuto)}>
    <div className={styles.raceHeader}>
      <div>
        <div className={styles.raceTitle}><Icon size={13} />{title}</div>
        <div className={styles.raceModel}>{run?.servedModel ? shortModel(run.servedModel) : run ? "dry-run placeholder · no actual model" : error ? "request unavailable" : "no response"}</div>
      </div>
      {verdict && status ? <Badge tone={tone}>{STATUS_LABELS[status]}</Badge> : <Badge tone="zinc">CLAUDE BASELINE</Badge>}
    </div>
    <div className={styles.raceMetrics}>
      <div className={styles.raceMetric}><div className={styles.raceMetricLabel}>TTFT · {live ? "MEASURED" : "UNAVAILABLE"}</div><div className={styles.raceMetricValue}>{formatMs(readMeasured(run?.metrics?.ttftMs))}</div></div>
      <div className={styles.raceMetric}><div className={styles.raceMetricLabel}>Latency · {live ? "MEASURED" : "UNAVAILABLE"}</div><div className={styles.raceMetricValue}>{formatMs(readMeasured(run?.metrics?.totalLatencyMs ?? run?.metrics?.latencyMs))}</div></div>
      <div className={styles.raceMetric}><div className={styles.raceMetricLabel}>Speed · {live ? "MEASURED" : "UNAVAILABLE"}</div><div className={styles.raceMetricValue}>{formatNumber(readMeasured(run?.metrics?.outputTokensPerSec), 1)} <span className={styles.dim} style={{ fontSize: 8 }}>tok/s</span></div></div>
      <div className={styles.raceMetric}><div className={styles.raceMetricLabel}>Cost · {live ? "ESTIMATED" : "UNAVAILABLE"}</div><div className={styles.raceMetricValue}>{formatUsd(run?.estimatedCost?.totalCostUsd)}</div></div>
    </div>
    <div className={styles.raceBody}>
      <div className={styles.raceOutputLabel}>Observed output</div>
      <pre className={styles.raceOutput}>{run ? output : error ?? "No output."}</pre>
      {verdict?.diffs.length ? <div className={styles.raceDiffList}>
        <div className={styles.raceOutputLabel}>Deterministic diffs</div>
        {verdict.diffs.map((diff, index) => <div className={styles.raceDiff} key={`${diff.code}-${diff.path}-${index}`}>
          <span className={styles.raceDiffCode}>{diff.code}</span>{diff.message}{diff.path ? ` (${diff.path})` : ""}
        </div>)}
      </div> : null}
      {verdict && !verdict.diffs.length && status === "VERIFIED_SAFE" ? <div className={styles.raceCostNote} style={{ color: "var(--emerald)" }}>All deterministic checks passed against the live Claude baseline.</div> : null}
      {run?.estimatedCost ? <div className={styles.raceCostNote}>List-price estimate from {run.metrics?.promptTokens?.value?.toLocaleString("en-US") ?? "—"} prompt + {run.metrics?.completionTokens?.value?.toLocaleString("en-US") ?? "—"} completion tokens · dated reference rates.</div> : null}
    </div>
  </article>;
}

export function LiveRaceCard({
  systemPrompt, onSystemPromptChange, schemaText, onSchemaTextChange, toolsText, onToolsTextChange,
  running, error, result, onRace,
}: {
  systemPrompt: string; onSystemPromptChange: (value: string) => void;
  schemaText: string; onSchemaTextChange: (value: string) => void;
  toolsText: string; onToolsTextChange: (value: string) => void;
  running: boolean; error: string | null; result: LiveRaceResponse | null; onRace: () => void;
}) {
  const [open, setOpen] = useState(true);

  return <section className={styles.card}>
    <button type="button" className={styles.collapsibleHeader} onClick={() => setOpen(value => !value)} aria-expanded={open}>
      <GitCompareArrows size={16} className={styles.iconBlue} />
      <span>
        <span className={styles.cardTitle}>Live Claude vs Nexus Race</span>
        <span className={styles.cardSub} style={{ display: "block" }}>Prompt lives in the command box above · configure the deterministic contract and inspect three-arm evidence here</span>
      </span>
      <ChevronDown size={16} className={cx(styles.collapsibleChevron, open && styles.collapsibleOpen)} />
    </button>
    {open ? <div className={styles.collapsibleBody}>
      <div className={styles.raceContractNote}>
        <strong>Live Race is selected.</strong> The prompt in the command box becomes the Claude baseline, then Fireworks Ultra-fast Open and Nexus Auto are compared with deterministic Tier 1–3 checks.
      </div>
      <div className={cx(styles.formGrid, styles.formGridWide)}>
        <label className={styles.formField}>
          <span className={styles.formFieldTop}><span className={styles.fieldLabel}>System prompt</span><span className={styles.formHint}>optional</span></span>
          <textarea className={styles.textarea} value={systemPrompt} onChange={event => onSystemPromptChange(event.target.value)} rows={6} placeholder="Optional system instructions…" />
        </label>
        <label className={styles.formField}>
          <span className={styles.formFieldTop}><span className={styles.fieldLabel}>Expected JSON Schema</span><span className={styles.formHint}>blank = exact text parity</span></span>
          <textarea className={styles.textarea} value={schemaText} onChange={event => onSchemaTextChange(event.target.value)} rows={7} spellCheck={false} placeholder="Leave blank for exact-text parity" />
        </label>
        <label className={styles.formField}>
          <span className={styles.formFieldTop}><span className={styles.fieldLabel}>Tools JSON</span><span className={styles.formHint}>optional</span></span>
          <textarea className={styles.textarea} value={toolsText} onChange={event => onToolsTextChange(event.target.value)} rows={7} spellCheck={false} placeholder='[{"type":"function","function":{"name":"lookup_order","parameters":{}}}]' />
        </label>
      </div>
      <div className={styles.formActions}>
        <button type="button" className={cx(styles.btn, styles.btnPrimary)} onClick={onRace} disabled={running}>
          {running ? <Spinner /> : <Play size={13} />}{running ? "Racing live models…" : "Race Live"}
        </button>
        <span className={styles.formHint}>No API key? Returns clearly stamped DRY-RUN placeholders and blocked verdicts.</span>
      </div>
      {error ? <div className={styles.errorBanner} style={{ marginTop: 12 }} role="alert">{error}</div> : null}
      {result ? <>
        {result.executionMode === "DRY_RUN_SIMULATED" ? <div className={styles.noticeBanner} style={{ marginTop: 12 }}>
          DRY-RUN MODE · No live responses were generated. Add FIREWORKS_API_KEY on the server and restart to race real models.
        </div> : null}
        <div className={styles.raceGrid}>
          <RaceArm title="Live Claude Baseline" kind="baseline" run={result.baseline} error={result.errors?.claude_baseline?.message} />
          <RaceArm title="Fireworks Ultra-Fast Open" kind="fast" run={result.fast} verdict={result.fastVerdict} error={result.errors?.fast?.message} />
          <RaceArm title="Nexus Auto · auto" kind="auto" run={result.auto} verdict={result.autoVerdict} error={result.errors?.auto?.message} />
        </div>
        <div className={styles.formHint} style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 6 }}>
          <CircleDollarSign size={11} /> Cost figures are ESTIMATED list-price math from measured token counts. Latency and throughput are MEASURED from live streams when available.
        </div>
      </> : null}
    </div> : null}
  </section>;
}
