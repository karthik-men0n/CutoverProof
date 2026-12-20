import { ArrowLeft, ShieldAlert } from "lucide-react";
import Link from "next/link";
import styles from "@/components/workbench.module.css";

export default function NotFound() {
  return <main id="main" className={styles.shell} style={{ display: "grid", placeItems: "center", padding: 24 }}>
    <div className={styles.emptyState} style={{ minHeight: "70vh" }}>
      <span className={styles.emptyIcon}><ShieldAlert size={19} /></span>
      <h1 className={styles.emptyTitle} style={{ margin: 0, fontSize: 20 }}>404 · Receipt not found</h1>
      <p className={styles.emptyText}>This route is not part of the CutoverProof workbench. Return to the replay console to verify a cutover.</p>
      <Link href="/" className={`${styles.btn} ${styles.btnPrimary}`}><ArrowLeft size={13} />Back to workbench</Link>
    </div>
  </main>;
}
