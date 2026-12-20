import tools from "./tool-calling.json";
import extraction from "./structured-extraction.json";
import ops from "./mixed-ops-triage.json";
import { canonicalJson, sha256 } from "../canonical";
import { normalizeTrace } from "../trace-parser";

function dataset(id: string, title: string, rows: readonly unknown[]) {
  const traces = rows.map(normalizeTrace);
  return {
    id, title, source: "SYNTHETIC_REFERENCE" as const, traces,
    traceCount: traces.length,
    /** SHA-256 of canonical suite JSON (independent of indentation and newlines). */
    contentHash: sha256(canonicalJson(rows)),
    /** Hash used by the compiler to bind the normalized replay input. */
    replayInputHash: sha256(canonicalJson(traces)),
  };
}

export const DATASETS = [
  dataset("tool-calling", "SaaS and e-commerce tool calling", tools),
  dataset("structured-extraction", "Structured document extraction", extraction),
  dataset("mixed-ops-triage", "Mixed incident and operations triage", ops),
] as const;
export const DATASETS_BY_ID = new Map(DATASETS.map((suite) => [suite.id, suite]));
