import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { compileArtifacts } from "../src/lib/compiler";
import { DATASETS } from "../src/lib/datasets";
import type { TraceReplayResultWithCost } from "../src/lib/fireworks";

interface BenchmarkFile {
  completedAt: string;
  environment: { fastModel: string; claudeModel: string };
  configurations: { id: string; label: string; results: TraceReplayResultWithCost[] }[];
}

async function main() {
  const raw = JSON.parse(await readFile(path.resolve("benchmarks/latest-run.json"), "utf8")) as BenchmarkFile;
  const configuration = raw.configurations.find(entry => entry.id === "hybrid");
  if (!configuration) throw new Error("Hybrid configuration was not found in benchmarks/latest-run.json.");
  const traces = DATASETS.flatMap(dataset => [...dataset.traces]);
  const artifacts = compileArtifacts({
    traces,
    results: configuration.results,
    completedAt: raw.completedAt,
    baselineModel: raw.environment.claudeModel,
    fastModel: raw.environment.fastModel,
    claudeModel: raw.environment.claudeModel,
  });
  // Keep the proof directory inside the repository so the generated files
  // resolve the repo's locked vitest/typescript dependencies while compiling.
  const proofDirectory = await mkdtemp(path.join(process.cwd(), ".export-proof-"));
  try {
    const middlewarePath = path.join(proofDirectory, "cutover-middleware.ts");
    const regressionPath = path.join(proofDirectory, "cutover-regression.test.ts");
    await writeFile(middlewarePath, artifacts["cutover-middleware.ts"], "utf8");
    await writeFile(regressionPath, artifacts["cutover-regression.test.ts"], "utf8");
    console.log(`Compiled artifacts from ${configuration.label} into ${path.relative(process.cwd(), proofDirectory)}`);

    execFileSync(process.execPath, [
      path.resolve("node_modules/typescript/bin/tsc"), "--noEmit", "--strict", "--skipLibCheck",
      "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "Bundler", "--lib", "ES2022,DOM",
      middlewarePath, regressionPath,
    ], { stdio: "inherit" });
    console.log("PASS · tsc --noEmit on generated cutover-middleware.ts + cutover-regression.test.ts");

    execFileSync(process.execPath, [
      path.resolve("node_modules/vitest/vitest.mjs"), "run", "--root", proofDirectory, "cutover-regression.test.ts",
    ], { stdio: "inherit" });
    console.log("PASS · vitest on generated cutover-regression.test.ts");
  } finally {
    await rm(proofDirectory, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Export proof failed.");
  process.exitCode = 1;
});
