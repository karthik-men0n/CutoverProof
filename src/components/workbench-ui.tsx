import type { ReactNode } from "react";
import styles from "./workbench.module.css";
import type { Tone } from "./workbench-utils";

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
