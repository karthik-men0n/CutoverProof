"use client";

import {
  AlertTriangle, ArrowUp, Braces, Database, FileArchive, GitBranch, Menu, MessagesSquare,
  Paperclip, Radio, ShieldCheck, Sparkles, Terminal, Upload, X, Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { parseTraceFile, type TraceImportResult } from "@/lib/trace-parser";
import { ExportPanel } from "./ExportPanel";
import {
  DEFAULT_RACE_PROMPT, DEFAULT_RACE_SCHEMA, DEFAULT_RACE_SYSTEM, LiveRaceCard,
} from "./LiveRaceCard";
import { NexusHud } from "./NexusHud";
import { ReplayPanel } from "./ReplayPanel";
import { ShadowPanel } from "./ShadowPanel";
import styles from "./workbench.module.css";
import { CLAUDE_MODELS, cx, FAST_MODELS, SUITE_DEFINITIONS } from "./workbench-ui";
import {
  buildRaceHud, buildReplayHud, readSseStream, shortModel, type HealthInfo, type HudSnapshot,
  type LiveRaceResponse, type ReplayMode, type ReplayResult, type ReplayRunRequest, type RunCompleteInfo,
  type RunStartInfo, type TraceRecord, type TraceTileState,
} from "./workbench-utils";

type Tab = "replay" | "shadow" | "export";
type CommandMode = ReplayMode | "live_race";
type Source = { kind: "dataset"; id: string } | { kind: "custom"; traces: TraceRecord[]; fileName: string };

interface TraceResultEvent {
  traceId: string; trace?: TraceTileState["trace"]; result?: TraceTileState["stage1"];
  verdict: NonNullable<TraceTileState["verdict"]>; preliminary?: boolean; error?: TraceTileState["error"];
}
interface EscalationResultEvent {
  traceId: string; trace?: TraceTileState["trace"]; stage1?: TraceTileState["stage1"]; result?: TraceTileState["stage2"];
  verdict: NonNullable<TraceTileState["verdict"]>; error?: TraceTileState["error"]; costSummary?: TraceTileState["costSummary"];
}

const SUITE_ICONS = [Database, Braces, MessagesSquare] as const;

export function Workbench() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [tab, setTab] = useState<Tab>("replay");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [runStatus, setRunStatus] = useState<HudSnapshot["runStatus"]>("idle");
  const [executionMode, setExecutionMode] = useState<HudSnapshot["executionMode"]>(null);
  const [runInfo, setRunInfo] = useState<RunStartInfo | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [tiles, setTiles] = useState<Map<string, TraceTileState>>(() => new Map());
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [completed, setCompleted] = useState<RunCompleteInfo | null>(null);
  const [raceHud, setRaceHud] = useState<HudSnapshot | null>(null);

  const [source, setSource] = useState<Source>({ kind: "dataset", id: "tool-calling" });
  const [replayMode, setReplayMode] = useState<ReplayMode>("open_with_claude_escalation");
  const [commandMode, setCommandMode] = useState<CommandMode>("open_with_claude_escalation");
  const [fastModel, setFastModel] = useState<string>(FAST_MODELS[0].value);
  const [escalationModel, setEscalationModel] = useState<string>(CLAUDE_MODELS[0].value);
  const [concurrency, setConcurrency] = useState("16");
  const [latencySla, setLatencySla] = useState("");

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<string | null>(null);
  const [uploadResult, setUploadResult] = useState<TraceImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const [racePrompt, setRacePrompt] = useState(DEFAULT_RACE_PROMPT);
  const [raceSystemPrompt, setRaceSystemPrompt] = useState(DEFAULT_RACE_SYSTEM);
  const [raceSchemaText, setRaceSchemaText] = useState(DEFAULT_RACE_SCHEMA);
  const [raceToolsText, setRaceToolsText] = useState("");
  const [raceRunning, setRaceRunning] = useState(false);
  const [raceError, setRaceError] = useState<string | null>(null);
  const [raceResult, setRaceResult] = useState<LiveRaceResponse | null>(null);

  const [exporting, setExporting] = useState(false);
  const [topExportError, setTopExportError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pulseTimers = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  useEffect(() => {
    let alive = true;
    fetch("/api/health", { cache: "no-store" }).then(response => response.ok ? response.json() : null)
      .then((data: HealthInfo | null) => { if (alive && data?.ok) setHealth(data); }).catch(() => undefined);
    return () => {
      alive = false;
      abortRef.current?.abort();
      pulseTimers.current.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setSidebarOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sidebarOpen]);

  const beginReplay = useCallback((request: ReplayRunRequest) => {
    abortRef.current?.abort();
    pulseTimers.current.forEach(clearTimeout);
    pulseTimers.current = [];
    const controller = new AbortController();
    abortRef.current = controller;
    setRaceHud(null); setRunStatus("running"); setRunError(null); setCompleted(null); setSelectedTraceId(null);
    setTiles(new Map()); setRunInfo(null); setExecutionMode(null);
    let terminal = false;
    void (async () => {
      try {
        const response = await fetch("/api/replay", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), signal: controller.signal,
        });
        await readSseStream(response, (event, raw) => {
          if (controller.signal.aborted) return;
          if (event === "run_start") {
            const info = raw as RunStartInfo;
            setRunInfo(info); setExecutionMode(info.executionMode);
            const initial = new Map<string, TraceTileState>();
            for (const traceId of info.traceIds) initial.set(traceId, { traceId });
            setTiles(initial);
          } else if (event === "trace_result") {
            const data = raw as TraceResultEvent;
            setTiles(previous => {
              const next = new Map(previous);
              const existing = next.get(data.traceId) ?? { traceId: data.traceId };
              next.set(data.traceId, {
                ...existing, trace: data.trace ?? existing.trace, stage1: data.result ?? existing.stage1,
                verdict: data.verdict, preliminary: data.preliminary ?? false, error: data.error ?? existing.error,
              });
              return next;
            });
          } else if (event === "escalation_result") {
            const data = raw as EscalationResultEvent;
            const repaired = data.verdict.status === "ESCALATED_PROVEN";
            setTiles(previous => {
              const next = new Map(previous);
              const existing = next.get(data.traceId) ?? { traceId: data.traceId };
              next.set(data.traceId, {
                ...existing, trace: data.trace ?? existing.trace, stage1: data.stage1 ?? existing.stage1,
                stage2: data.result ?? existing.stage2, verdict: data.verdict, preliminary: false,
                error: data.error ?? existing.error, costSummary: data.costSummary ?? existing.costSummary, pulse: repaired,
              });
              return next;
            });
            if (repaired) {
              const timer = setTimeout(() => {
                setTiles(previous => {
                  const current = previous.get(data.traceId);
                  if (!current?.pulse) return previous;
                  const next = new Map(previous);
                  next.set(data.traceId, { ...current, pulse: false });
                  return next;
                });
              }, 2800);
              pulseTimers.current.push(timer);
            }
          } else if (event === "run_complete") {
            const info = raw as RunCompleteInfo;
            terminal = true;
            setCompleted(info); setRunStatus("complete"); setExecutionMode(info.executionMode);
            setRunInfo(previous => previous ? { ...previous, executionMode: info.executionMode } : previous);
            setTiles(previous => {
              const next = new Map(previous);
              for (const entry of info.result.results) {
                const existing = next.get(entry.traceId) ?? { traceId: entry.traceId };
                next.set(entry.traceId, {
                  ...existing, stage1: entry.stage1 ?? existing.stage1, stage2: entry.stage2 ?? existing.stage2,
                  verdict: entry.verdict, preliminary: false, costSummary: entry.costSummary ?? existing.costSummary,
                });
              }
              return next;
            });
          } else if (event === "error") {
            const data = raw as { message?: string };
            terminal = true;
            setRunError(data.message ?? "Replay failed."); setRunStatus("error");
          }
        });
        if (!terminal && !controller.signal.aborted) {
          setRunError("The replay stream ended before run_complete."); setRunStatus("error");
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setRunError(cause instanceof Error ? cause.message : "Replay failed."); setRunStatus("error");
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    })();
  }, []);

  const launchReplay = useCallback((nextSource: Source = source, overrides: { mode?: ReplayMode } = {}) => {
    const nextMode = overrides.mode ?? replayMode;
    const parsedConcurrency = Number(concurrency);
    if (!Number.isInteger(parsedConcurrency) || parsedConcurrency < 1 || parsedConcurrency > 32) {
      setValidationError("Concurrency must be an integer between 1 and 32."); return;
    }
    let sla: number | null = null;
    if (latencySla.trim()) {
      sla = Number(latencySla);
      if (!Number.isFinite(sla) || sla <= 0) {
        setValidationError("Latency SLA must be a positive number of milliseconds."); return;
      }
    }
    setValidationError(null);
    setSelectedTraceId(null);
    setTab("replay");
    beginReplay({
      ...(nextSource.kind === "dataset" ? { datasetId: nextSource.id } : { customTraces: nextSource.traces }),
      mode: nextMode, fastModel, escalationModel, concurrency: parsedConcurrency, latencySlaMs: sla,
    });
  }, [source, replayMode, concurrency, latencySla, fastModel, escalationModel, beginReplay]);

  const stopReplay = useCallback(() => {
    if (!abortRef.current) return;
    abortRef.current.abort();
    abortRef.current = null;
    setRunError("Run stopped by you. Partial streamed evidence remains visible."); setRunStatus("error");
  }, []);

  const chooseSuite = useCallback((datasetId: string) => {
    const next: Source = { kind: "dataset", id: datasetId };
    setSource(next);
    setCommandMode(replayMode);
    setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
    launchReplay(next, { mode: replayMode });
  }, [launchReplay, replayMode]);

  const goToTab = useCallback((nextTab: Tab) => {
    setTab(nextTab);
    setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  function chooseRouting(next: ReplayMode) {
    setReplayMode(next);
    setCommandMode(next);
    setSidebarOpen(false);
  }

  function chooseCommandMode(next: CommandMode) {
    setCommandMode(next);
    if (next !== "live_race") setReplayMode(next);
  }

  async function runLiveRace() {
    if (raceRunning) return;
    setRaceError(null);
    let expectedSchema: unknown;
    let tools: unknown;
    try { expectedSchema = raceSchemaText.trim() ? JSON.parse(raceSchemaText) : undefined; }
    catch { setRaceError("Expected JSON Schema is not valid JSON."); return; }
    if (expectedSchema !== undefined && (expectedSchema === null || typeof expectedSchema !== "object") && typeof expectedSchema !== "boolean") {
      setRaceError("Expected JSON Schema must be a JSON object or boolean."); return;
    }
    try { tools = raceToolsText.trim() ? JSON.parse(raceToolsText) : undefined; }
    catch { setRaceError("Tools JSON is not valid JSON."); return; }
    if (tools !== undefined && !Array.isArray(tools)) { setRaceError("Tools JSON must be an array of function tool definitions."); return; }
    setRaceRunning(true);
    try {
      const response = await fetch("/api/live-race", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: racePrompt, systemPrompt: raceSystemPrompt, expectedSchema, tools }),
      });
      const data = await response.json() as LiveRaceResponse | { error?: { message?: string } };
      if (!response.ok || !("ok" in data)) throw new Error("error" in data ? data.error?.message ?? "Live race failed." : "Live race failed.");
      setRaceResult(data);
      setRaceHud(buildRaceHud(data));
    } catch (cause) {
      setRaceError(cause instanceof Error ? cause.message : "Live race failed.");
    } finally { setRaceRunning(false); }
  }

  function openUpload() {
    setUploadOpen(true);
    setUploadFile(null);
    setUploadResult(null);
    setSidebarOpen(false);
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
    setCommandMode(replayMode);
    launchReplay(next, { mode: replayMode });
  }

  async function quickExport() {
    if (!completed?.artifacts) {
      goToTab("export");
      return;
    }
    if (exporting) return;
    setExporting(true); setTopExportError(null);
    try {
      const response = await fetch("/api/export", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ artifacts: completed.artifacts }),
      });
      if (!response.ok) {
        let message = `Export failed (HTTP ${response.status}).`;
        try { const data = await response.json() as { error?: { message?: string } }; if (data.error?.message) message = data.error.message; } catch { /* Generic status. */ }
        throw new Error(message);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = "cutoverproof-bundle.zip";
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      URL.revokeObjectURL(url);
    } catch (cause) { setTopExportError(cause instanceof Error ? cause.message : "Export failed."); }
    finally { setExporting(false); }
  }

  const replayHud = useMemo(() => buildReplayHud({
    tiles, result: (completed?.result ?? null) as ReplayResult | null, executionMode, runStatus,
  }), [tiles, completed, executionMode, runStatus]);
  const hud = raceHud ?? replayHud;
  const statusMode = executionMode ?? (health ? (health.fireworksConfigured ? "LIVE" : "DRY_RUN_SIMULATED") : null);
  const statusText = statusMode === "LIVE" ? "LIVE · FIREWORKS NEXUS" : statusMode === "DRY_RUN_SIMULATED" ? "DRY-RUN" : "CHECKING NEXUS";
  const sourceTitle = source.kind === "dataset"
    ? (health?.datasets.find(dataset => dataset.id === source.id)?.title ?? SUITE_DEFINITIONS.find(suite => suite.id === source.id)?.title ?? source.id)
    : source.fileName;
  const runningReplay = runStatus === "running";
  const canRunCommand = commandMode === "live_race" ? !raceRunning && !!racePrompt.trim() : !runningReplay && !raceRunning;
  const commandLabel = commandMode === "live_race" ? "Run live race" : "Run Cutover Proof";

  return <div className={styles.shell}>
    <div className={cx(styles.sidebarBackdrop, sidebarOpen && styles.sidebarBackdropOpen)} onMouseDown={() => setSidebarOpen(false)} aria-hidden="true" />
    <aside id="workbench-sidebar" className={cx(styles.sidebar, sidebarOpen && styles.sidebarOpen)} aria-label="CutoverProof workspace">
      <div className={styles.sidebarHead}>
        <span className={styles.workspaceMark}><ShieldCheck size={16} strokeWidth={2.2} /></span>
        <span className={styles.workspaceIdentity}>
          <strong>CutoverProof</strong>
          <span><i className={cx(styles.dot, statusMode === "LIVE" ? styles.dotLive : statusMode === "DRY_RUN_SIMULATED" ? styles.dotDry : styles.dotIdle)} />{statusMode === "LIVE" ? "Live workspace" : statusMode === "DRY_RUN_SIMULATED" ? "Dry-run workspace" : "Checking Nexus"}</span>
        </span>
        <button type="button" className={styles.sidebarClose} onClick={() => setSidebarOpen(false)} aria-label="Close navigation"><X size={16} /></button>
      </div>

      <nav className={styles.sideNav} aria-label="Primary navigation">
        <button type="button" className={cx(styles.navItem, tab === "replay" && styles.navItemActive)} onClick={() => goToTab("replay")} aria-current={tab === "replay" ? "page" : undefined}>
          <Terminal size={16} />Replay &amp; Verify
        </button>
        <button type="button" className={cx(styles.navItem, tab === "shadow" && styles.navItemActive)} onClick={() => goToTab("shadow")} aria-current={tab === "shadow" ? "page" : undefined}>
          <Radio size={16} />Live Shadow Proxy
        </button>
        <button type="button" className={cx(styles.navItem, tab === "export" && styles.navItemActive)} onClick={() => goToTab("export")} aria-current={tab === "export" ? "page" : undefined}>
          <FileArchive size={16} />Export &amp; Certificate
          {completed?.artifacts ? <span className={styles.navTag}>READY</span> : null}
        </button>
      </nav>

      <div className={styles.sideSection}>
        <div className={styles.sideLabel}>Trace Suites</div>
        {SUITE_DEFINITIONS.map((suite, index) => {
          const Icon = SUITE_ICONS[index];
          const active = tab === "replay" && source.kind === "dataset" && source.id === suite.id;
          return <button type="button" key={suite.id} className={cx(styles.sideLink, active && styles.sideLinkActive)} onClick={() => chooseSuite(suite.id)}>
            <Icon size={15} /><span>{suite.label}</span>
          </button>;
        })}
        <button type="button" className={styles.sideLink} onClick={openUpload}><Upload size={15} /><span>+ Upload JSONL</span></button>
      </div>

      <div className={styles.sideSection}>
        <div className={styles.sideLabel}>Routing</div>
        <button type="button" className={cx(styles.sideLink, replayMode === "open_with_claude_escalation" && styles.sideLinkActive)} onClick={() => chooseRouting("open_with_claude_escalation")}>
          <GitBranch size={15} /><span>Open + Claude Escalation</span>
        </button>
        <button type="button" className={cx(styles.sideLink, replayMode === "nexus_auto" && styles.sideLinkActive)} onClick={() => chooseRouting("nexus_auto")}>
          <Sparkles size={15} /><span>Nexus Auto (auto)</span>
        </button>
        <label className={styles.sideField}>
          <span>Fast open model</span>
          <select value={fastModel} disabled={replayMode === "nexus_auto"} onChange={event => setFastModel(event.target.value)}
            title={replayMode === "nexus_auto" ? "Nexus Auto chooses the model for each turn" : "Stage 1 Fireworks open-weight model"}>
            {FAST_MODELS.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
          </select>
        </label>
        <label className={styles.sideField}>
          <span>Claude escalation</span>
          <select value={escalationModel} onChange={event => setEscalationModel(event.target.value)}>
            {CLAUDE_MODELS.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
          </select>
        </label>
      </div>

      <div className={styles.sidebarFooter}>
        <div className={styles.providerStatus}>
          <span className={cx(styles.dot, statusMode === "LIVE" ? styles.dotLive : statusMode === "DRY_RUN_SIMULATED" ? styles.dotDry : styles.dotIdle)} />
          <span>{statusMode === "LIVE" ? "Live · Fireworks Nexus" : statusMode === "DRY_RUN_SIMULATED" ? "Dry-run · Fireworks Nexus" : "Checking Fireworks Nexus"}</span>
        </div>
        <div className={styles.providerHint}>Provider Key: Console-managed</div>
      </div>
    </aside>

    <div className={styles.workspace}>
      <main className={styles.main} id="main">
        <div className={styles.canvasTopbar}>
          <button type="button" className={styles.menuButton} onClick={() => setSidebarOpen(true)} aria-label="Open navigation" aria-controls="workbench-sidebar" aria-expanded={sidebarOpen}>
            <Menu size={18} />
          </button>
          <div className={styles.canvasTopActions}>
            <span className={cx(styles.statusBadge, statusMode === "LIVE" ? styles.statusLive : statusMode === "DRY_RUN_SIMULATED" ? styles.statusDry : styles.statusIdle)} role="status" aria-live="polite">
              <span className={cx(styles.dot, statusMode === "LIVE" ? styles.dotPulse : undefined)} />{statusText}
            </span>
            <button type="button" className={styles.exportTopBtn} onClick={() => void quickExport()} disabled={exporting} title={completed?.artifacts ? "Download cutoverproof-bundle.zip" : "Open export and certificate"}>
              <FileArchive size={14} />{exporting ? "Packaging…" : "Export ZIP"}
            </button>
          </div>
        </div>

        <header className={styles.hero}>
          <span className={styles.heroEmblem}><ShieldCheck size={18} strokeWidth={2.1} /></span>
          <h1>CutoverProof</h1>
          <p>Replay traces across Fireworks open models and Claude — prove parity deterministically</p>
        </header>
        {topExportError ? <div className={styles.errorBanner} role="alert"><AlertTriangle size={15} />{topExportError}</div> : null}

        {tab === "replay" ? <section className={styles.commandBox} aria-label="CutoverProof command box">
          <div className={styles.commandInputRow}>
            <Sparkles size={17} className={styles.commandSpark} />
            {commandMode === "live_race"
              ? <textarea className={styles.commandInput} value={racePrompt} onChange={event => setRacePrompt(event.target.value)} rows={2} placeholder="Ask a deterministic question to race across Claude, Fireworks open and Nexus Auto…" aria-label="Live race prompt" />
              : <div className={styles.commandReplayPrompt}><strong>Replay {sourceTitle}</strong><span>Deterministic verification · Tier 1–3 · {replayMode === "nexus_auto" ? "Nexus Auto (auto)" : `${shortModel(fastModel)} → ${shortModel(escalationModel)}`}</span></div>}
          </div>
          <div className={styles.commandToolbar}>
            <div className={styles.commandSegmented} role="group" aria-label="Command mode">
              <button type="button" className={cx(styles.commandSegment, commandMode === "open_with_claude_escalation" && styles.commandSegmentActive)} onClick={() => chooseCommandMode("open_with_claude_escalation")}>
                Hybrid Open+Claude
              </button>
              <button type="button" className={cx(styles.commandSegment, commandMode === "nexus_auto" && styles.commandSegmentActive)} onClick={() => chooseCommandMode("nexus_auto")}>
                Nexus Auto
              </button>
              <button type="button" className={cx(styles.commandSegment, commandMode === "live_race" && styles.commandSegmentActive)} onClick={() => chooseCommandMode("live_race")}>
                Live Race
              </button>
            </div>
            <div className={styles.commandControls}>
              <label className={styles.modelChip} title="Fast Fireworks open-weight model">
                <Zap size={11} />
                <select value={fastModel} disabled={commandMode === "nexus_auto"} onChange={event => setFastModel(event.target.value)} aria-label="Fast open model">
                  {FAST_MODELS.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
                </select>
              </label>
              <button type="button" className={styles.commandIconButton} onClick={openUpload} aria-label="Upload JSONL or JSON traces" title="Upload JSONL"><Paperclip size={16} /></button>
              <button type="button" className={cx(styles.runArrow, !canRunCommand && styles.runArrowMuted)} onClick={() => { if (commandMode === "live_race") void runLiveRace(); else launchReplay(source, { mode: commandMode }); }}
                disabled={!canRunCommand} aria-label={commandLabel} title={commandLabel}>
                <ArrowUp size={17} strokeWidth={2.3} />
              </button>
            </div>
          </div>
          {raceError && commandMode === "live_race" ? <div className={styles.commandError} role="alert">{raceError}</div> : null}
        </section> : null}

        <NexusHud health={health} hud={hud} activeDataset={tab === "replay" && source.kind === "dataset" ? source.id : null} onSelectSuite={chooseSuite} />

        <div className={styles.canvasStack}>
          {tab === "replay" ? <>
            {commandMode === "live_race" ? <LiveRaceCard systemPrompt={raceSystemPrompt} onSystemPromptChange={setRaceSystemPrompt}
              schemaText={raceSchemaText} onSchemaTextChange={setRaceSchemaText} toolsText={raceToolsText} onToolsTextChange={setRaceToolsText}
              running={raceRunning} error={raceError} result={raceResult} onRace={() => void runLiveRace()} /> : null}
            <ReplayPanel health={health} runStatus={runStatus} executionMode={executionMode} runInfo={runInfo}
              runError={runError} validationError={validationError} tiles={[...tiles.values()]} selectedTraceId={selectedTraceId}
              onSelectTrace={setSelectedTraceId} onStop={stopReplay} completed={completed}
              source={source} mode={replayMode} fastModel={fastModel} escalationModel={escalationModel} concurrency={concurrency} latencySla={latencySla}
              onModeChange={next => { setReplayMode(next); setCommandMode(next); }}
              onFastModelChange={setFastModel} onEscalationModelChange={setEscalationModel}
              onConcurrencyChange={value => { setConcurrency(value); setValidationError(null); }}
              onLatencySlaChange={value => { setLatencySla(value); setValidationError(null); }}
              onLaunch={() => launchReplay()} onOpenUpload={openUpload} onSelectSuite={chooseSuite} />
          </> : null}
          {tab === "shadow" ? <ShadowPanel health={health} /> : null}
          {tab === "export" ? <ExportPanel completed={completed} onGoReplay={() => goToTab("replay")} /> : null}
        </div>
      </main>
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
            Use {uploadResult?.traces.length ?? 0} traces &amp; run
          </button>
        </div>
      </div>
    </div> : null}
  </div>;
}
