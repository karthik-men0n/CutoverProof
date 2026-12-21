import type { ReactNode } from "react";
import styles from "./workbench.module.css";
import type { Tone } from "./workbench-utils";

export const SUITE_DEFINITIONS = [
  {
    id: "tool-calling",
    label: "Tool Calling · 25",
    title: "Tool calling",
    count: 25,
    band: "cream",
    description: "Tool AST, argument parity and destructive safety",
  },
  {
    id: "structured-extraction",
    label: "Structured Extraction · 20",
    title: "Structured extraction",
    count: 20,
    band: "sage",
    description: "Strict JSON, schema parity and grounded fields",
  },
  {
    id: "mixed-ops-triage",
    label: "Mixed Ops + Subjective · 15",
    title: "Mixed ops + subjective",
    count: 15,
    band: "blush",
    description: "Operational checks plus subjective guardrails",
  },
] as const;

export const FAST_MODELS = [
  { value: "accounts/fireworks/models/deepseek-v4p1-flash-1214", label: "DeepSeek V4.1 Flash 1214", shortLabel: "DeepSeek V4.1" },
  { value: "accounts/fireworks/models/glm-5p3-flash", label: "GLM 5.3 Flash", shortLabel: "GLM 5.3" },
] as const;

export const CLAUDE_MODELS = [
  { value: "claude-opus-5-5", label: "Claude Opus 5.5", shortLabel: "Opus 5.5" },
  { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", shortLabel: "Sonnet 5.5" },
] as const;

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}
export function toneClass(tone: Tone): string {
  return tone === "emerald" ? styles.badgeEmerald : tone === "amber" ? styles.badgeAmber : tone === "rose" ? styles.badgeRose
    : tone === "sky" ? styles.badgeSky : styles.badgeZinc;
}
export function Badge({ tone, children, title, pulse = false }: { tone: Tone; children: ReactNode; title?: string; pulse?: boolean }) {
  return <span className={cx(styles.badge, toneClass(tone))} title={title}>
    {pulse ? <span className={cx(styles.dot, styles.dotPulse)} /> : null}{children}
  </span>;
}
export function ProvenanceTag({ kind }: { kind: "MEASURED" | "ESTIMATED" }) {
  return <span className={cx(styles.tag, kind === "MEASURED" ? styles.tagMeasured : styles.tagEstimated)}>{kind}</span>;
}
export function Spinner() {
  return <span className={styles.spinner} aria-hidden="true" />;
}
