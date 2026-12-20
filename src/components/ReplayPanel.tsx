"use client";

import {
  AlertTriangle, Database, FileUp, GitBranch, ListTree, Play, Sparkles, Upload, X,
} from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { parseTraceFile, type TraceImportResult } from "@/lib/trace-parser";
import styles from "./workbench.module.css";
import { LiveRaceCard } from "./LiveRaceCard";
import { ReceiptDrawer } from "./ReceiptDrawer";
import { TraceMatrix } from "./TraceMatrix";
import { Badge, cx, Spinner } from "./workbench-ui";
import {
  formatTime, hashShort, ROUTE_LABELS, ROUTE_TONES, shortModel, type ExecutionMode, type HealthInfo, type HudSnapshot,
  type LiveRaceResponse, type ReplayMode, type ReplayRunRequest, type RunCompleteInfo, type RunStartInfo, type TraceRecord, type TraceTileState,
} from "./workbench-utils";

const DATASET_IDS = ["tool-calling", "structured-extraction", "mixed-ops-triage"] as const;
const DATASET_PILLS: Record<(typeof DATASET_IDS)[number], string> = {
  "tool-calling": "Tool Calling · 25",
  "structured-extraction": "Structured Extraction · 20",
  "mixed-ops-triage": "Mixed Ops + Subjective · 15",
};
const FAST_MODELS = [
  { value: "accounts/fireworks/models/deepseek-v4p1-flash-1214", label: "DeepSeek V4.1 Flash 1214" },
  { value: "accounts/fireworks/models/glm-5p3-flash", label: "GLM 5.3 Flash" },
];
const CLAUDE_MODELS = [
  { value: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
];

type Source = { kind: "dataset"; id: string } | { kind: "custom"; traces: TraceRecord[]; fileName: string };

export function ReplayPanel({ health, runStatus, executionMode, runInfo, runError, tiles, selectedTraceId, onSelectTrace, onRun, onStop, completed, onRaceResult }: {
  health: HealthInfo | null; runStatus: HudSnapshot["runStatus"]; executionMode: ExecutionMode | null;
  runInfo: RunStartInfo | null; runError: string | null; tiles: TraceTileState[]; selectedTraceId: string | null;
  onSelectTrace: (traceId: string | null) => void; onRun: (request: ReplayRunRequest) => void; onStop: () => void;
  completed: RunCompleteInfo | null; onRaceResult: (result: LiveRaceResponse) => void;
}) {
  const [source, setSource] = useState<Source>({ kind: "dataset", id: "tool-calling" });
  const [mode, setMode] = useState<ReplayMode>("open_with_claude_escalation");
  const [fastModel, setFastModel] = useState(FAST_MODELS[0].value);
  const [escalationModel, setEscalationModel] = useState(CLAUDE_MODELS[0].value);
  const [concurrency, setConcurrency] = useState("16");
  const [latencySla, setLatencySla] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<string | null>(null);
  const [uploadResult, setUploadResult] = useState<TraceImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const running = runStatus === "running";
  const selectedTile = tiles.find(tile => tile.traceId === selectedTraceId) ?? null;

  function start(nextSource: Source = source, overrides: { mode?: ReplayMode } = {}) {
    const nextMode = overrides.mode ?? mode;
    const parsedConcurrency = Number(concurrency);
    if (!Number.isInteger(parsedConcurrency) || parsedConcurrency < 1 || parsedConcurrency > 32) {
      setValidationError("Concurrency must be an integer between 1 and 32."); return;
    }
    let sla: number | null = null;
    if (latencySla.trim()) {
      sla = Number(latencySla);
      if (!Number.isFinite(sla) || sla <= 0) { setValidationError("Latency SLA must be a positive number of milliseconds."); return; }
    }
    setValidationError(null);
    onSelectTrace(null);
    onRun({
      ...(nextSource.kind === "dataset" ? { datasetId: nextSource.id } : { customTraces: nextSource.traces }),
      mode: nextMode, fastModel, escalationModel, concurrency: parsedConcurrency, latencySlaMs: sla,
    });
  }

  function chooseDataset(id: string) {
    const next: Source = { kind: "dataset", id };
    setSource(next);
    start(next);
  }

  async function readFile(file: File) {
    setUploadFile(file.name);
    setUploadResult(null);
    try {
      const content = await file.text();
      setUploadResult(parseTraceFile(content, file.name));
    } catch {
      setUploadResult({ traces: [], errors: [{ line: 1, message: "The file could not be read as text." }] });
    }
  }
  function onDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (file) void readFile(file);
  }
  function useUploaded() {
    if (!uploadResult?.traces.length || !uploadFile) return;
    const next: Source = { kind: "custom", traces: uploadResult.traces, fileName: uploadFile };
    setSource(next);
    setUploadOpen(false);
    start(next);
  }

  const tileById = new Map(tiles.map(tile => [tile.traceId, tile]));
  const selectedDataset = source.kind === "dataset" ? health?.datasets.find(dataset => dataset.id === source.id) : undefined;
  const totalTraces = runInfo?.traceCount ?? 0;

  return <>
    <div className={styles.sectionStack}>
      <section className={styles.card}>
        <div className={styles.controlCard}>
          <div className={styles.controlRow}>
            <div className={styles.pillGroup} aria-label="Dataset presets">
              {DATASET_IDS.map(id => <button type="button" key={id} className={cx(styles.pill, source.kind === "dataset" && source.id === id && styles.pillActive)}
                onClick={() => chooseDataset(id)} title="Select and immediately stream this replay">
                <Database size={13} />{DATASET_PILLS[id]}
              </button>)}
              {source.kind === "custom" ? <button type="button" className={cx(styles.pill, styles.pillActive, styles.pillCustom)} onClick={() => start(source)}>
                <FileUp size={13} />Custom · {source.traces.length} traces
              </button> : null}
            </div>
            <button type="button" className={cx(styles.btn, styles.btnGhost)} onClick={() => { setUploadOpen(true); setUploadFile(null); setUploadResult(null); }}>
              <Upload size={13} />Upload JSONL
            </button>
          </div>

          <div className={styles.controlRow}>
            <div className={styles.segmented} role="group" aria-label="Replay mode">
              <button type="button" className={cx(styles.segment, mode === "open_with_claude_escalation" && styles.segmentActive)} onClick={() => setMode("open_with_claude_escalation")}>
                <GitBranch size={12} />Open + Claude Escalation
              </button>
              <button type="button" className={cx(styles.segment, mode === "nexus_auto" && styles.segmentActive)} onClick={() => setMode("nexus_auto")}>
                <Sparkles size={12} />Nexus Auto (auto)
              </button>
            </div>
            <div className={styles.controlDivider} />
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Fast open model</span>
              <select className={styles.select} value={fastModel} disabled={mode === "nexus_auto"} onChange={event => setFastModel(event.target.value)}
                title={mode === "nexus_auto" ? "Nexus Auto chooses the model for each turn" : "Stage 1 Fireworks open-weight model"}>
                {FAST_MODELS.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
              </select>
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Claude escalation</span>
              <select className={styles.select} value={escalationModel} onChange={event => setEscalationModel(event.target.value)}>
                {CLAUDE_MODELS.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
              </select>
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Concurrency</span>
              <input className={styles.input} type="number" min={1} max={32} value={concurrency} onChange={event => setConcurrency(event.target.value)} />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Latency SLA · ms</span>
              <input className={`${styles.input} ${styles.inputSla}`} type="number" min={1} placeholder="optional" value={latencySla} onChange={event => setLatencySla(event.target.value)} />
            </label>
            <div className={styles.controlSpacer} />
            {running ? <button type="button" className={cx(styles.btn, styles.btnGhost)} onClick={onStop}><X size={13} />Stop stream</button> : null}
            <button type="button" className={cx(styles.btn, styles.btnPrimary, styles.cta)} onClick={() => start()} disabled={running}>
              {running ? <Spinner /> : <Play size={14} />}{running ? `Verifying… ${tiles.filter(tile => tile.verdict).length}/${totalTraces || "…"}` : "Run Cutover Proof"}
            </button>
          </div>

          {validationError || runError ? <div className={styles.errorBanner} role="alert"><AlertTriangle size={15} style={{ flex: "none", marginTop: 1 }} /><span>{validationError ?? runError}</span></div> : null}
          {executionMode === "DRY_RUN_SIMULATED" && runInfo ? <div className={styles.noticeBanner}>
            <AlertTriangle size={14} />DRY-RUN MODE · No provider requests were made. Replay outputs are simulated from recorded baselines; served-model, latency and cost metrics stay unavailable.
          </div> : null}
          <div className={styles.runMeta}>
            <span>SOURCE <strong style={{ color: "var(--muted)" }}>{source.kind === "dataset" ? (selectedDataset?.title ?? source.id) : source.fileName}</strong></span>
            {runInfo ? <>
              <span>·</span><span>RUN <span className="mono">{runInfo.runId.slice(0, 8)}</span></span>
              <span>·</span><span>{runInfo.traceCount} traces</span>
              <span>·</span><span>{runInfo.mode === "nexus_auto" ? "model: auto" : shortModel(runInfo.fastModel)}</span>
              <span>·</span><span>started {formatTime(runInfo.startedAt)}</span>
              {runInfo.latencySlaMs ? <><span>·</span><span>SLA {runInfo.latencySlaMs} ms</span></> : null}
            </> : <><span>·</span><span>Click a preset pill for a one-click stream, or configure and run</span></>}
            {runInfo?.dataset?.contentHash ? <><span>·</span><span title={runInfo.dataset.contentHash}>dataset sha256 {hashShort(runInfo.dataset.contentHash)}</span></> : null}
          </div>
        </div>
      </section>

      <TraceMatrix tiles={tiles} selectedId={selectedTraceId} onSelect={onSelectTrace} runStatus={runStatus} executionMode={executionMode} totalCount={totalTraces} />

      <section className={styles.card} aria-labelledby="clusters-title">
        <div className={styles.cardHeader}>
          <div>
            <h2 className={styles.cardTitle} id="clusters-title"><ListTree size={15} /> Cluster Routing Table</h2>
            <p className={styles.cardSub}>Deterministic structural cohorts from this replay. Recommended routes are replay evidence, not predictions for unseen prompts.</p>
          </div>
          <div className={styles.headerRight}><span className={styles.eyebrow}>{completed ? `${completed.clusters.length} clusters discovered` : "Awaiting completed run"}</span></div>
        </div>
        {completed?.clusters.length ? <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Cluster fingerprint</th><th>Task type</th><th>Structure</th><th>Traces</th><th>Pass rate</th><th>Recommended route</th></tr></thead>
            <tbody>
              {completed.clusters.map(cluster => {
                const passed = cluster.traceIds.filter(id => {
                  const status = tileById.get(id)?.verdict?.status;
                  return status === "VERIFIED_SAFE" || status === "ESCALATED_PROVEN";
                }).length;
                const rate = cluster.traceIds.length ? Math.round((passed / cluster.traceIds.length) * 100) : 0;
                return <tr key={cluster.fingerprint}>
                  <td><span className={styles.fingerprint} title={cluster.fingerprint}>{cluster.fingerprint.slice(0, 12)}</span></td>
                  <td><strong>{cluster.features.taskType}</strong>{cluster.failureCodes.length ? <div className={styles.codeChips}>{cluster.failureCodes.slice(0, 4).map(code => <span className={styles.codeChip} key={code}>{code}</span>)}</div> : null}</td>
                  <td><div className={styles.structure}><span>tokens {cluster.features.promptTokenBucket}</span><span>tools {cluster.features.toolCount}</span><span>schema depth {cluster.features.schemaNestingDepth}</span><span>tier {cluster.features.failureTier}</span></div></td>
                  <td><span className="mono">{cluster.traceIds.length}</span></td>
                  <td><div className={styles.passWrap}><div className={styles.passBar}><div className={styles.passFill} style={{ width: `${rate}%` }} /></div><span className={styles.passText}>{passed}/{cluster.traceIds.length} · {rate}%</span></div></td>
                  <td><Badge tone={ROUTE_TONES[cluster.action]}>{ROUTE_LABELS[cluster.action]}</Badge></td>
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

      <LiveRaceCard onResult={onRaceResult} />
    </div>

    {uploadOpen ? <div className={styles.modalBackdrop} onMouseDown={event => { if (event.target === event.currentTarget) setUploadOpen(false); }}>
      <div className={styles.modal} role="dialog" aria-modal="true" aria-label="Upload JSONL or JSON traces">
        <div className={styles.modalHeader}>
          <div><h2 className={styles.modalTitle}>Upload production traces</h2><p className={styles.cardSub}>CutoverProof native, OpenAI chat logs, Langfuse or Helicone exports · .jsonl or .json</p></div>
          <button type="button" className={cx(styles.btn, styles.btnGhost, styles.btnSmall)} style={{ marginLeft: "auto" }} onClick={() => setUploadOpen(false)} aria-label="Close upload dialog"><X size={15} /></button>
        </div>
        <div className={styles.modalBody}>
          <label className={styles.dropzone} onDragOver={event => event.preventDefault()} onDrop={onDrop}>
            <Upload size={22} />
            <strong style={{ color: "var(--text)", fontSize: 12.5 }}>{uploadFile ?? "Drop a .jsonl or .json file here"}</strong>
            <span style={{ fontSize: 11 }}>or click to choose a file from disk</span>
            <input ref={fileRef} className={styles.fileInput} type="file" accept=".json,.jsonl,application/json" onChange={event => { const file = event.target.files?.[0]; if (file) void readFile(file); event.target.value = ""; }} />
          </label>
          {uploadResult ? <>
            {uploadResult.traces.length ? <div className={styles.successNote}>{uploadResult.traces.length} valid trace{uploadResult.traces.length === 1 ? "" : "s"} parsed and normalized. {uploadResult.traces.filter(trace => trace.verifiable).length} verifiable, {uploadResult.traces.filter(trace => !trace.verifiable).length} subjective/unverified.</div> : null}
            {uploadResult.errors.length ? <div className={styles.errorList}>
              <div className={styles.errorListTitle}>{uploadResult.errors.length} ROW{uploadResult.errors.length === 1 ? "" : "S"} REJECTED · line-numbered validation</div>
              {uploadResult.errors.slice(0, 40).map((error, index) => <div className={styles.errorLine} key={`${error.line}-${index}`}>line {error.line} · {error.message}</div>)}
              {uploadResult.errors.length > 40 ? <div className={styles.errorLine}>… {uploadResult.errors.length - 40} more errors</div> : null}
            </div> : null}
            {!uploadResult.traces.length ? <div className={styles.errorBanner}><AlertTriangle size={15} />No valid traces were found. Fix the reported lines and try again.</div> : null}
          </> : null}
        </div>
        <div className={styles.modalFooter}>
          <button type="button" className={cx(styles.btn, styles.btnGhost)} onClick={() => setUploadOpen(false)}>Cancel</button>
          <button type="button" className={cx(styles.btn, styles.btnPrimary)} disabled={!uploadResult?.traces.length} onClick={useUploaded}>
            <Play size={13} />Use {uploadResult?.traces.length ?? 0} traces & run
          </button>
        </div>
      </div>
    </div> : null}

    <ReceiptDrawer tile={selectedTile} onClose={() => onSelectTrace(null)} />
  </>;
}
