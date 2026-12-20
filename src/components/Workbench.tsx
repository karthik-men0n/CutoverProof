"use client";

import { FileArchive, Radio, Terminal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExportPanel } from "./ExportPanel";
import { NexusHud } from "./NexusHud";
import { ReplayPanel } from "./ReplayPanel";
import { ShadowPanel } from "./ShadowPanel";
import styles from "./workbench.module.css";
import { cx } from "./workbench-ui";
import {
  buildRaceHud, buildReplayHud, readSseStream, type HealthInfo, type HudSnapshot, type LiveRaceResponse, type ReplayResult,
  type ReplayRunRequest, type RunCompleteInfo, type RunStartInfo, type TraceTileState,
} from "./workbench-utils";

type Tab = "replay" | "shadow" | "export";
interface TraceResultEvent {
  traceId: string; trace?: TraceTileState["trace"]; result?: TraceTileState["stage1"];
  verdict: NonNullable<TraceTileState["verdict"]>; preliminary?: boolean; error?: TraceTileState["error"];
}
interface EscalationResultEvent {
  traceId: string; trace?: TraceTileState["trace"]; stage1?: TraceTileState["stage1"]; result?: TraceTileState["stage2"];
  verdict: NonNullable<TraceTileState["verdict"]>; error?: TraceTileState["error"]; costSummary?: TraceTileState["costSummary"];
}

export function Workbench() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [tab, setTab] = useState<Tab>("replay");
  const [runStatus, setRunStatus] = useState<HudSnapshot["runStatus"]>("idle");
  const [executionMode, setExecutionMode] = useState<HudSnapshot["executionMode"]>(null);
  const [runInfo, setRunInfo] = useState<RunStartInfo | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [tiles, setTiles] = useState<Map<string, TraceTileState>>(() => new Map());
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [completed, setCompleted] = useState<RunCompleteInfo | null>(null);
  const [raceHud, setRaceHud] = useState<HudSnapshot | null>(null);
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

  const startReplay = useCallback((request: ReplayRunRequest) => {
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

  const stopReplay = useCallback(() => {
    if (!abortRef.current) return;
    abortRef.current.abort();
    abortRef.current = null;
    setRunError("Run stopped by you. Partial streamed evidence remains visible."); setRunStatus("error");
  }, []);
  const onRaceResult = useCallback((result: LiveRaceResponse) => { setRaceHud(buildRaceHud(result)); }, []);
  const replayHud = useMemo(() => buildReplayHud({
    tiles, result: (completed?.result ?? null) as ReplayResult | null, executionMode, runStatus,
  }), [tiles, completed, executionMode, runStatus]);
  const hud = raceHud ?? replayHud;
  const traceCount = runInfo?.traceCount ?? 0;
  const totalDatasets = health?.datasets.reduce((sum, dataset) => sum + dataset.traceCount, 0) ?? 60;

  return <div className={styles.shell}>
    <NexusHud health={health} hud={hud} />
    <nav className={styles.tabsBar} aria-label="CutoverProof workbench">
      <div className={styles.tabsInner}>
        <button type="button" className={cx(styles.tab, tab === "replay" && styles.tabActive)} onClick={() => setTab("replay")} aria-current="page">
          <Terminal size={14} />Replay &amp; Verify
        </button>
        <button type="button" className={cx(styles.tab, tab === "shadow" && styles.tabActive)} onClick={() => setTab("shadow")}>
          <Radio size={14} />Live Shadow Proxy
        </button>
        <button type="button" className={cx(styles.tab, tab === "export" && styles.tabActive)} onClick={() => setTab("export")}>
          <FileArchive size={14} />Export &amp; Proof Certificate
          {completed?.artifacts ? <span className={styles.tag} style={{ color: "var(--emerald)", fontSize: 8 }}>READY</span> : null}
        </button>
        <div className={styles.tabMeta}>
          {runInfo ? <>
            <span>RUN {runInfo.runId.slice(0, 8)}</span><span>·</span><span>{runInfo.mode === "nexus_auto" ? "model: auto" : "open + Claude escalation"}</span><span>·</span><span>{runInfo.traceCount} traces</span>
          </> : <><span>{totalDatasets} reference traces</span><span>·</span><span>deterministic verifier v1</span><span>·</span><span>{health ? (health.fireworksConfigured ? "Nexus key present" : "dry-run fallback") : "loading health"}</span></>}
        </div>
      </div>
    </nav>
    <main className={styles.main} id="main">
      {tab === "replay" ? <ReplayPanel health={health} runStatus={runStatus} executionMode={executionMode} runInfo={runInfo} runError={runError}
        tiles={[...tiles.values()]} selectedTraceId={selectedTraceId} onSelectTrace={setSelectedTraceId}
        onRun={startReplay} onStop={stopReplay} completed={completed} onRaceResult={onRaceResult} /> : null}
      {tab === "shadow" ? <ShadowPanel health={health} /> : null}
      {tab === "export" ? <ExportPanel completed={completed} onGoReplay={() => setTab("replay")} /> : null}
    </main>
  </div>;
}
