import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExecutionResult, TestCaseContract } from "../src/runner.ts";
import { C, printBox } from "./lib/copilot-runner.ts";

interface TraceRun {
  testId: string;
  featureId: string;
  verdict: "PASS" | "FAIL";
  trace: string[];
}

interface TraceBundle {
  traceId: string;
  seed: number;
  description: string;
  runs: TraceRun[];
}

interface SeededCase extends TestCaseContract {
  featureId: string;
  name: string;
}

const ROOT = resolve(import.meta.dirname, "..");

function getArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

async function main() {
  const traceArg = getArg("--trace");
  const goldenPath = resolve(ROOT, "scripts", "golden-trace.json");
  const golden = JSON.parse(readFileSync(goldenPath, "utf8")) as TraceBundle;

  let candidate: TraceBundle;

  if (traceArg) {
    const targetPath = resolve(ROOT, traceArg);
    if (!existsSync(targetPath)) {
      console.error(`REPLAY ERROR: Trace file not found: ${traceArg}`);
      process.exit(1);
    }
    candidate = JSON.parse(readFileSync(targetPath, "utf8")) as TraceBundle;
  } else {
    // Live offline deterministic replay: re-execute current src/runner.ts against recorded seeded inputs
    const fixtures = JSON.parse(
      readFileSync(resolve(ROOT, "fixtures", "test-cases.seeded.json"), "utf8")
    ) as { seed: number; cases: SeededCase[] };

    const mod = (await import(
      pathToFileURL(resolve(ROOT, "src", "runner.ts")).href
    )) as { executeTestCase: (tc: TestCaseContract) => ExecutionResult };

    candidate = {
      traceId: "live-src-runner",
      seed: fixtures.seed,
      description: "Re-executing current src/runner.ts offline against recorded failure inputs (0 LLM / 0 network calls)",
      runs: fixtures.cases.map((c) => {
        const res = mod.executeTestCase(c);
        return {
          testId: c.testId,
          featureId: c.featureId,
          verdict: res.verdict,
          trace: res.trace,
        };
      }),
    };
  }

  console.log("");
  printBox(
    [
      `${C.bold}${C.cyan}DETERMINISTIC GOLDEN-TRACE REPLAY (0 LLM calls · 0 live API calls)${C.reset}`,
      `${C.dim}Source : ${candidate.traceId} — ${candidate.description}${C.reset}`,
      `${C.dim}Golden : scripts/golden-trace.json (seed ${golden.seed})${C.reset}`,
    ],
    C.cyan
  );
  console.log("");

  let mismatches = 0;

  for (const gRun of golden.runs) {
    const cRun = candidate.runs.find((r) => r.testId === gRun.testId);
    if (!cRun) {
      console.log(`  ${C.red}${C.bold}MISS ${C.reset} ${gRun.testId} [${gRun.featureId}] — missing from replay output`);
      mismatches++;
      continue;
    }

    const stepDiffs: string[] = [];
    if (gRun.verdict !== cRun.verdict) {
      stepDiffs.push(`verdict: golden='${gRun.verdict}' vs replay='${cRun.verdict}'`);
    }
    const maxSteps = Math.max(gRun.trace.length, cRun.trace.length);
    for (let i = 0; i < maxSteps; i++) {
      if (gRun.trace[i] !== cRun.trace[i]) {
        stepDiffs.push(
          `step ${i + 1}: golden='${gRun.trace[i] ?? "<missing>"}' vs replay='${cRun.trace[i] ?? "<missing>"}'`
        );
      }
    }

    if (stepDiffs.length === 0) {
      console.log(
        `  ${C.green}${C.bold}MATCH${C.reset} ${gRun.testId} [${gRun.featureId}] — all ${gRun.trace.length} trace steps match golden (${gRun.verdict})`
      );
    } else {
      mismatches++;
      console.log(`  ${C.red}${C.bold}DIFF ${C.reset} ${gRun.testId} [${gRun.featureId}]`);
      for (const d of stepDiffs) console.log(`        ${C.yellow}-> ${d}${C.reset}`);
    }
  }

  console.log("");
  if (mismatches === 0) {
    printBox(
      [
        `${C.green}${C.bold}✓ REPLAY RESULT: MATCH (0 trace regressions against golden-v1)${C.reset}`,
        `${C.bold}TAKEAWAY:${C.reset} Current src/runner.ts reproduces every validation step identically offline — safe to ship.`,
      ],
      C.green
    );
    console.log("");
    process.exit(0);
  } else {
    printBox(
      [
        `${C.red}${C.bold}✗ REPLAY RESULT: ${mismatches} trace divergence(s) detected against golden-v1${C.reset}`,
        `${C.bold}TAKEAWAY:${C.reset} Offline replay caught missing validation steps in <1s without calling an LLM or live API.`,
      ],
      C.red
    );
    console.log("");
    process.exit(1);
  }
}

await main();
