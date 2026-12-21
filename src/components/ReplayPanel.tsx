"use client";

import { AlertTriangle, FileUp, ListTree, Play, Settings2, Upload, X } from "lucide-react";
import styles from "./workbench.module.css";
import { ReceiptDrawer } from "./ReceiptDrawer";
import { TraceMatrix } from "./TraceMatrix";
import { Badge, CLAUDE_MODELS, cx, FAST_MODELS, Spinner, SUITE_DEFINITIONS } from "./workbench-ui";
import {
  formatTime, hashShort, ROUTE_LABELS, ROUTE_TONES, shortModel, type ExecutionMode, type HealthInfo, type HudSnapshot,
  type ReplayMode, type RunCompleteInfo, type RunStartInfo, type TraceRecord, type TraceTileState,
} from "./workbench-utils";

export type ReplaySource = { kind: "dataset"; id: string } | { kind: "custom"; traces: TraceRecord[]; fileName: string };

export function ReplayPanel({
  health, runStatus, executionMode, runInfo, runError, validationError, tiles, selectedTraceId, onSelectTrace, onStop, completed,
  source, mode, fastModel, escalationModel, concurrency, latencySla, onModeChange, onFastModelChange, onEscalationModelChange,
  onConcurrencyChange, onLatencySlaChange, onLaunch, onOpenUpload, onSelectSuite,
}: {
  health: HealthInfo | null; runStatus: HudSnapshot["runStatus"]; executionMode: ExecutionMode | null;
  runInfo: RunStartInfo | null; runError: string | null; validationError: string | null; tiles: TraceTileState[];
  selectedTraceId: string | null; onSelectTrace: (traceId: string | null) => void; onStop: () => void; completed: RunCompleteInfo | null;
  source: ReplaySource; mode: ReplayMode; fastModel: string; escalationModel: string; concurrency: string; latencySla: string;
  onModeChange: (value: ReplayMode) => void; onFastModelChange: (value: string) => void; onEscalationModelChange: (value: string) => void;
  onConcurrencyChange: (value: string) => void; onLatencySlaChange: (value: string) => void; onLaunch: () => void; onOpenUpload: () => void;
  onSelectSuite: (datasetId: string) => void;
}) {
  const running = runStatus === "running";
  const selectedTile = tiles.find(tile => tile.traceId === selectedTraceId) ?? null;
  const tileById = new Map(tiles.map(tile => [tile.traceId, tile]));
  const selectedDataset = source.kind === "dataset" ? health?.datasets.find(dataset => dataset.id === source.id) : undefined;
  const sourceTitle = source.kind === "dataset" ? (selectedDataset?.title ?? source.id) : source.fileName;
  const totalTraces = runInfo?.traceCount ?? 0;

  return <>
    <section className={styles.card} aria-labelledby="replay-title">
      <div className={styles.cardHeader}>
        <div>
          <h2 className={styles.cardTitle} id="replay-title"><Settings2 size={15} />Replay run</h2>
          <p className={styles.cardSub}>Choose a trace suite from the sidebar or cards, or configure the current run and launch deterministic verification.</p>
        </div>
        <div className={styles.headerRight}>
          {running ? <button type="button" className={cx(styles.btn, styles.btnGhost)} onClick={onStop}><X size={13} />Stop stream</button> : null}
          {!running ? <span className={styles.eyebrow}>Deterministic Tier 1–3</span> : null}
        </div>
      </div>
      <div className={styles.controlCard}>
        <div className={styles.controlRow}>
          <div className={styles.pillGroup} aria-label="Suite presets">
            {SUITE_DEFINITIONS.map(suite => <button type="button" key={suite.id}
              className={cx(styles.pill, source.kind === "dataset" && source.id === suite.id && styles.pillActive)}
              onClick={() => onSelectSuite(suite.id)} title="Select and immediately stream this replay">
              {suite.label}
            </button>)}
            {source.kind === "custom" ? <span className={cx(styles.pill, styles.pillActive, styles.pillCustom)}>
              <FileUp size={13} />Custom · {source.traces.length} traces
            </span> : null}
          </div>
          <button type="button" className={cx(styles.btn, styles.btnGhost)} onClick={onOpenUpload}><Upload size={13} />Upload JSONL</button>
        </div>

        <div className={styles.controlGrid}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Routing mode</span>
            <select className={styles.select} value={mode} onChange={event => onModeChange(event.target.value as ReplayMode)}>
              <option value="open_with_claude_escalation">Open + Claude</option>
              <option value="nexus_auto">Nexus Auto</option>
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Fast open model</span>
            <select className={styles.select} value={fastModel} disabled={mode === "nexus_auto"} onChange={event => onFastModelChange(event.target.value)}
              title={mode === "nexus_auto" ? "Nexus Auto chooses the model for each turn" : "Stage 1 Fireworks open-weight model"}>
              {FAST_MODELS.map(model => <option key={model.value} value={model.value} title={model.label}>{model.shortLabel}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Claude escalation</span>
            <select className={styles.select} value={escalationModel} onChange={event => onEscalationModelChange(event.target.value)}>
              {CLAUDE_MODELS.map(model => <option key={model.value} value={model.value} title={model.label}>{model.shortLabel}</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Concurrency</span>
            <input className={styles.input} type="number" min={1} max={32} value={concurrency} onChange={event => onConcurrencyChange(event.target.value)} />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Latency SLA · ms</span>
            <input className={`${styles.input} ${styles.inputSla}`} type="number" min={1} placeholder="optional" value={latencySla} onChange={event => onLatencySlaChange(event.target.value)} />
          </label>
          <button type="button" className={cx(styles.btn, styles.btnPrimary, styles.cta)} onClick={onLaunch} disabled={running}>
            {running ? <Spinner /> : <Play size={14} />}{running ? `Verifying… ${tiles.filter(tile => tile.verdict).length}/${totalTraces || "…"}` : "Run Cutover Proof"}
          </button>
        </div>

        {validationError || runError ? <div className={styles.errorBanner} role="alert"><AlertTriangle size={15} style={{ flex: "none", marginTop: 1 }} /><span>{validationError ?? runError}</span></div> : null}
        {executionMode === "DRY_RUN_SIMULATED" && runInfo ? <div className={styles.noticeBanner}>
          <AlertTriangle size={14} />DRY-RUN MODE · No provider requests were made. Replay outputs are simulated from recorded baselines; served-model, latency and cost metrics stay unavailable.
        </div> : null}
        <div className={styles.runMeta}>
          <span>SOURCE <strong>{sourceTitle}</strong></span>
          {runInfo ? <>
            <span>·</span><span>RUN <span className="mono">{runInfo.runId.slice(0, 8)}</span></span>
            <span>·</span><span>{runInfo.traceCount} traces</span>
            <span>·</span><span>{runInfo.mode === "nexus_auto" ? "model: auto" : `${shortModel(fastModel)} → ${shortModel(escalationModel)}`}</span>
            <span>·</span><span>started {formatTime(runInfo.startedAt)}</span>
            {runInfo.latencySlaMs ? <><span>·</span><span>SLA {runInfo.latencySlaMs} ms</span></> : null}
          </> : <><span>·</span><span>Click a suite shortcut for a one-click stream, or configure and run</span></>}
          {runInfo?.dataset?.contentHash ? <><span>·</span><span title={runInfo.dataset.contentHash}>dataset sha256 {hashShort(runInfo.dataset.contentHash)}</span></> : null}
        </div>
      </div>
    </section>

    <TraceMatrix tiles={tiles} selectedId={selectedTraceId} onSelect={onSelectTrace} runStatus={runStatus} executionMode={executionMode} totalCount={totalTraces} />

    <section className={styles.card} aria-labelledby="clusters-title">
      <div className={styles.cardHeader}>
        <div>
          <h2 className={styles.cardTitle} id="clusters-title"><ListTree size={15} />Cluster Routing Table</h2>
          <p className={styles.cardSub}>Deterministic structural cohorts from this replay. Recommended routes are replay evidence, not predictions for unseen prompts.</p>
        </div>
        <div className={styles.headerRight}><span className={styles.eyebrow}>{completed ? `${completed.clusters.length} clusters discovered` : "Awaiting completed run"}</span></div>
      </div>
      {completed?.clusters.length ? <div className={styles.tableWrap}>
        <table className={cx(styles.table, styles.clusterTable)}>
          <thead><tr><th>Route</th><th>Cluster / task</th><th>Structure</th><th className={styles.numCell}>Traces</th><th className={styles.numCell}>Pass rate</th><th>Failure codes</th></tr></thead>
          <tbody>
            {completed.clusters.map(cluster => {
              const passed = cluster.traceIds.filter(id => {
                const status = tileById.get(id)?.verdict?.status;
                return status === "VERIFIED_SAFE" || status === "ESCALATED_PROVEN";
              }).length;
              const rate = cluster.traceIds.length ? Math.round((passed / cluster.traceIds.length) * 100) : 0;
              return <tr key={cluster.fingerprint}>
                <td data-label="Route"><Badge tone={ROUTE_TONES[cluster.action]}>{ROUTE_LABELS[cluster.action]}</Badge></td>
                <td data-label="Cluster / task"><strong>{cluster.features.taskType}</strong><span className={styles.fingerprint} title={cluster.fingerprint}>{cluster.fingerprint.slice(0, 12)}</span></td>
                <td data-label="Structure"><div className={styles.structure}><span>tokens {cluster.features.promptTokenBucket}</span><span>tools {cluster.features.toolCount}</span><span>schema depth {cluster.features.schemaNestingDepth}</span><span>tier {cluster.features.failureTier}</span></div></td>
                <td className={styles.numCell} data-label="Traces"><span className="mono">{cluster.traceIds.length}</span></td>
                <td className={styles.numCell} data-label="Pass rate"><div className={styles.passWrap}><div className={styles.passBar}><div className={styles.passFill} style={{ width: `${rate}%` }} /></div><span className={styles.passText}>{passed}/{cluster.traceIds.length} · {rate}%</span></div></td>
                <td data-label="Failure codes">{cluster.failureCodes.length ? <div className={styles.codeChips}>{cluster.failureCodes.slice(0, 4).map(code => <span className={styles.codeChip} key={code}>{code}</span>)}</div> : <span className={styles.dim}>—</span>}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div> : <div className={styles.emptyState} style={{ minHeight: 130 }}>
        <span className={styles.emptyIcon}><ListTree size={17} /></span>
        <div className={styles.emptyTitle}>Clusters appear when the replay completes</div>
        <div className={styles.emptyText}>Each row groups traces by task type, tool count, schema nesting depth and first failed verifier tier.</div>
      </div>}
    </section>

    <ReceiptDrawer tile={selectedTile} onClose={() => onSelectTrace(null)} />
  </>;
}
