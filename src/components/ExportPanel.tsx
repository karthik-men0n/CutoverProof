"use client";

import {
  AlertTriangle, Check, Copy, Download, FileArchive, FileCode2, FileJson, FileText, Landmark, ShieldCheck,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { UsageSavingsResult } from "@/lib/savings";
import type { CutoverProofCertificate } from "@/lib/types";
import styles from "./workbench.module.css";
import { Badge, cx, ProvenanceTag, Spinner } from "./workbench-ui";
import { formatCompact, formatMs, formatNumber, formatTime, formatUsd, hashShort, shortModel, type RunCompleteInfo } from "./workbench-utils";

const PREVIEW_FILES = [
  { name: "cutover-middleware.ts", label: "cutover-middleware.ts", icon: FileCode2 },
  { name: "nexus-policy.json", label: "nexus-policy.json", icon: FileJson },
  { name: "litellm-router.yaml", label: "litellm-router.yaml", icon: FileText },
  { name: "cutover-regression.test.ts", label: "cutover-regression.test.ts", icon: FileCode2 },
] as const;
const KEYWORDS = new Set(["const", "let", "type", "export", "async", "await", "return", "if", "else", "function", "import", "from",
  "interface", "true", "false", "null", "undefined", "new", "for", "of", "try", "catch", "finally", "throw", "as", "in", "extends"]);
const TOKEN_PATTERN = /(\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|type|export|async|await|return|if|else|function|import|from|interface|true|false|null|undefined|new|for|of|try|catch|finally|throw|as|in|extends)\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$-]*(?=\s*:))/g;

function highlightLine(line: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of line.matchAll(TOKEN_PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(line.slice(last, index));
    const token = match[0];
    const cls = token.startsWith("//") || token.startsWith("#") ? styles.tokenComment
      : token.startsWith('"') || token.startsWith("'") || token.startsWith("`") ? styles.tokenString
        : /^\d/.test(token) ? styles.tokenNumber : KEYWORDS.has(token) ? styles.tokenKeyword : styles.tokenProperty;
    nodes.push(<span className={cls} key={`${index}-${token}`}>{token}</span>);
    last = index + token.length;
  }
  if (last < line.length) nodes.push(line.slice(last));
  return nodes;
}

function CodePreview({ code }: { code: string }) {
  const lines = code.replace(/\n$/, "").split("\n");
  return <div className={styles.codeScroll} tabIndex={0} aria-label="Artifact source preview">
    {lines.map((line, index) => <div className={styles.codeLine} key={index}>
      <span className={styles.codeLineNo}>{index + 1}</span>
      <span className={styles.codeLineText}>{highlightLine(line)}</span>
    </div>)}
  </div>;
}

export function ExportPanel({ completed, onGoReplay }: { completed: RunCompleteInfo | null; onGoReplay: () => void }) {
  const [preview, setPreview] = useState<(typeof PREVIEW_FILES)[number]["name"]>("cutover-middleware.ts");
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savings, setSavings] = useState<UsageSavingsResult | null>(null);
  const [savingsLoading, setSavingsLoading] = useState(true);
  let certificate: CutoverProofCertificate | null = null;
  if (completed?.artifacts) {
    try { certificate = JSON.parse(completed.artifacts["certificate.json"]) as CutoverProofCertificate; } catch { certificate = null; }
  }

  useEffect(() => {
    let alive = true;
    fetch("/api/savings", { cache: "no-store" }).then(response => response.json() as Promise<UsageSavingsResult>)
      .then(result => { if (alive) setSavings(result); })
      .catch(() => { if (alive) setSavings({ available: false, reason: "Could not reach the Fireworks Usage Savings endpoint." }); })
      .finally(() => { if (alive) setSavingsLoading(false); });
    return () => { alive = false; };
  }, []);

  async function copyDigest() {
    if (!certificate) return;
    try { await navigator.clipboard.writeText(certificate.digest); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* Clipboard optional. */ }
  }

  async function download() {
    if (!completed?.artifacts || downloading) return;
    setDownloading(true); setDownloadError(null);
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
    } catch (cause) { setDownloadError(cause instanceof Error ? cause.message : "Export failed."); }
    finally { setDownloading(false); }
  }

  const counts = certificate?.summary.counts.value;
  const latency = certificate?.summary.latency?.value;
  const mix = certificate?.summary.servedMix?.value;
  const cost = certificate?.summary.replayCostUsd?.value;
  const claudeCost = certificate?.summary.allClaudeBaselineCostUsd?.value;

  return <div className={styles.sectionStack}>
    <div className={styles.exportGrid}>
      <div>
        {certificate && completed ? <section className={cx(styles.card, styles.certCard)}>
          <div className={styles.cardHeader}>
            <div>
              <h2 className={styles.cardTitle}><ShieldCheck size={16} style={{ color: "var(--emerald)" }} /> CutoverProofCertificate</h2>
              <p className={styles.cardSub}>Deterministic SHA-256 integrity checksum over the certificate payload · issued {formatTime(certificate.issuedAt)} UTC</p>
            </div>
            <div className={styles.headerRight}>
              <Badge tone="emerald">VERIFIER {certificate.verifierVersion}</Badge>
              <button type="button" className={cx(styles.btn, styles.btnPrimary)} onClick={() => void download()} disabled={downloading}>
                {downloading ? <Spinner /> : <Download size={14} />}{downloading ? "Packaging…" : "Download Bundle"}
              </button>
            </div>
          </div>
          <div className={styles.cardBody}>
            <div className={styles.certDigestRow}>
              <span className={styles.certDigest}>{certificate.digest}</span>
              <button type="button" className={cx(styles.btn, styles.btnSmall)} onClick={() => void copyDigest()}>{copied ? <Check size={12} /> : <Copy size={12} />}{copied ? "Copied" : "Copy"}</button>
            </div>
            <div className={styles.certGrid}>
              <div className={cx(styles.certStat, styles.certStatWide)}>
                <div className={styles.certStatLabel}>Verdict counts <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.certStatValue}>
                  <span style={{ color: "var(--emerald)" }}>{counts?.verifiedSafe ?? 0} safe</span> · <span style={{ color: "var(--amber)" }}>{counts?.escalatedProven ?? 0} escalated</span> · <span style={{ color: "var(--rose)" }}>{counts?.blocked ?? 0} blocked</span> · <span style={{ color: "var(--muted)" }}>{counts?.unverifiable ?? 0} unverifiable</span>
                </div>
                <div className={styles.certStatSub}>{completed.result.results.length} traces · {completed.mode === "nexus_auto" ? "Nexus Auto" : "Open + Claude escalation"} · {completed.executionMode}</div>
              </div>
              <div className={cx(styles.certStat, styles.certStatWide)}>
                <div className={styles.certStatLabel}>Served-model mix <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.certStatValue}>{mix ? <><span style={{ color: "var(--emerald)" }}>{mix.openWeight} open</span> · <span style={{ color: "var(--amber)" }}>{mix.closedClaude} Claude</span> · {mix.closedOther} other · {mix.unknown} unknown</> : "Not captured"}</div>
                <div className={styles.certStatSub}>Classified only from actual served-model metadata returned by live responses.</div>
              </div>
              <div className={styles.certStat}>
                <div className={styles.certStatLabel}>Latency p50 / p95 <ProvenanceTag kind="MEASURED" /></div>
                <div className={styles.certStatValue}>{latency ? `${formatMs(latency.p50Ms)} / ${formatMs(latency.p95Ms)}` : "Not captured"}</div>
                <div className={styles.certStatSub}>{latency ? `${latency.samples} measured arm samples` : "No measured candidate latency"}</div>
              </div>
              <div className={styles.certStat}>
                <div className={styles.certStatLabel}>Replay cost vs Claude <ProvenanceTag kind="ESTIMATED" /></div>
                <div className={styles.certStatValue}>{formatUsd(cost)} <span className={styles.dim} style={{ fontSize: 10 }}>vs {formatUsd(claudeCost)}</span></div>
                <div className={styles.certStatSub}>List-price math from measured token usage; not an invoice.</div>
              </div>
              <div className={cx(styles.certStat, styles.certStatWide)}>
                <div className={styles.certStatLabel}>Dataset content SHA-256</div>
                <div className={styles.certStatValue} title={certificate.datasetHash}>{hashShort(certificate.datasetHash)}</div>
                <div className={styles.certStatSub}>{completed.dataset ? `${completed.dataset.title} · ${completed.dataset.id}` : "Custom uploaded / normalized traces"}</div>
              </div>
              <div className={cx(styles.certStat, styles.certStatWide)}>
                <div className={styles.certStatLabel}>Routing targets</div>
                <div className={styles.certStatValue} style={{ fontSize: 10.5 }}>Fast <span style={{ color: "var(--emerald)" }}>{shortModel(certificate.policy.fastModel)}</span> · Escalate <span style={{ color: "var(--amber)" }}>{shortModel(certificate.policy.claudeModel)}</span> · Default <span style={{ color: "var(--muted)" }}>Pin baseline</span></div>
                <div className={styles.certStatSub}>Digest binds dataset + verifier version + measured counts, latency, mix and costs.</div>
              </div>
            </div>
            <div className={styles.downloadRow}>
              <span className={styles.formHint}><FileArchive size={11} style={{ display: "inline", marginRight: 4 }} />5 artifacts · deterministic ZIP · treat as sensitive production data</span>
            </div>
            {downloadError ? <div className={styles.errorBanner} style={{ marginTop: 10 }} role="alert"><AlertTriangle size={15} />{downloadError}</div> : null}
          </div>
        </section> : <section className={styles.card}>
          <div className={styles.emptyState} style={{ minHeight: 250 }}>
            <span className={styles.emptyIcon}><FileArchive size={19} /></span>
            <div className={styles.emptyTitle}>No compiled artifacts yet</div>
            <div className={styles.emptyText}>Run a replay to compile the SHA-256 certificate, routing policy, portable middleware, LiteLLM config and regression suite. Simulated dry-runs do not compile production artifacts.</div>
            <button type="button" className={cx(styles.btn, styles.btnPrimary)} onClick={onGoReplay}><ShieldCheck size={13} />Go to Replay &amp; Verify</button>
          </div>
        </section>}

        {completed?.artifacts ? <section className={cx(styles.card, styles.previewCard)}>
          <div className={styles.cardHeader}>
            <div><h2 className={styles.cardTitle}><FileCode2 size={15} /> Production Artifacts</h2><p className={styles.cardSub}>Syntax-highlighted preview of the compiled, runnable outputs.</p></div>
          </div>
          <div className={styles.previewTabs} role="tablist" aria-label="Compiled artifact previews">
            {PREVIEW_FILES.map(file => {
              const Icon = file.icon;
              return <button type="button" role="tab" aria-selected={preview === file.name} key={file.name} className={cx(styles.previewTab, preview === file.name && styles.previewTabActive)} onClick={() => setPreview(file.name)}>
                <Icon size={11} style={{ display: "inline", marginRight: 5 }} />{file.label}
              </button>;
            })}
          </div>
          <CodePreview code={completed.artifacts[preview] ?? ""} />
        </section> : null}
      </div>

      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <div><h2 className={styles.cardTitle}><Landmark size={15} /> Fireworks Account Savings</h2><p className={styles.cardSub}>Live <span className="mono">usageSavings:query</span> · last 7 UTC days · grouped by model</p></div>
          <div className={styles.headerRight}>{savings?.available ? <Badge tone="emerald">AVAILABLE</Badge> : savingsLoading ? <Spinner /> : <Badge tone="zinc">UNAVAILABLE</Badge>}</div>
        </div>
        <div className={styles.cardBody}>
          {savingsLoading ? <div className={styles.savingsUnavailable}><Spinner /> Checking Fireworks account savings…</div>
            : !savings || !savings.available ? <div className={styles.savingsUnavailable}>
              <strong style={{ color: "var(--muted)" }}>No live savings data to show.</strong>
              <div style={{ marginTop: 6 }}>{savings && !savings.available ? savings.reason : "The endpoint did not return a response."}</div>
              <div style={{ marginTop: 8, fontSize: 11 }}>Configure <span className="mono">FIREWORKS_API_KEY</span> and <span className="mono">FIREWORKS_ACCOUNT_ID</span> on the server. No placeholder savings are displayed.</div>
            </div> : <>
              <div className={styles.eyebrow} style={{ marginBottom: 8 }}>Fireworks list-price estimate · not an invoice · <span style={{ color: "var(--amber)" }}>ESTIMATED</span></div>
              <div className={styles.savingsTotals}>
                <div className={styles.savingsTotal}><div className={styles.certStatLabel}>Actual cost</div><div className={styles.savingsTotalValue}>{formatUsd(savings.totalActualCost)}</div></div>
                <div className={styles.savingsTotal}><div className={styles.certStatLabel}>Opus baseline cost</div><div className={styles.savingsTotalValue}>{formatUsd(savings.totalOpusBaselineCost)}</div></div>
                <div className={styles.savingsTotal}><div className={styles.certStatLabel}>Estimated savings</div><div className={cx(styles.savingsTotalValue, savings.totalSavings >= 0 ? styles.savingsPositive : styles.savingsNegative)}>{formatUsd(savings.totalSavings)}</div></div>
              </div>
              <div className={styles.tableWrap}>
                <table className={cx(styles.table, styles.savingsTable)}>
                  <thead><tr><th>Model</th><th>Actual</th><th>Baseline</th><th>Savings</th><th>Cache hit</th></tr></thead>
                  <tbody>{savings.rows.map((row, index) => <tr key={`${row.model}-${index}`}>
                    <td data-label="Model"><span className={styles.savingsModel}>{row.model || (row.unknownModel ? "unattributed model" : "—")}</span></td>
                    <td data-label="Actual"><span className="mono">{formatUsd(row.actualCostUsd)}</span></td>
                    <td data-label="Baseline"><span className="mono">{formatUsd(row.opusBaselineCostUsd)}</span></td>
                    <td data-label="Savings"><span className={cx("mono", row.estimatedSavingsUsd >= 0 ? styles.savingsPositive : styles.savingsNegative)}>{formatUsd(row.estimatedSavingsUsd)}</span></td>
                    <td data-label="Cache hit"><span className="mono">{row.cacheHitRateFraction === undefined ? "—" : `${(row.cacheHitRateFraction * 100).toFixed(1)}%`}</span></td>
                  </tr>)}</tbody>
                </table>
              </div>
              {!savings.rows.length ? <div className={styles.muted} style={{ fontSize: 11, padding: "10px 0" }}>No eligible usage rows were returned for this window.</div> : null}
              <p className={styles.savingsNote}>
                Window {savings.window.startDate.year}-{String(savings.window.startDate.month).padStart(2, "0")}-{String(savings.window.startDate.day).padStart(2, "0")} → {savings.window.endDate.year}-{String(savings.window.endDate.month).padStart(2, "0")}-{String(savings.window.endDate.day).padStart(2, "0")} UTC (end exclusive).
                {savings.basis?.baselineModelId ? ` Baseline: ${savings.basis.baselineModelId}.` : ""} Public list prices exclude discounts, credits, taxes and negotiated rates.
              </p>
            </>}
        </div>
      </section>
    </div>
  </div>;
}
