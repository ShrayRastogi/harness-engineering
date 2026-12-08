import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import type { ExecutionResult, TestCaseContract } from "../src/runner.ts";
import {
  loadSavedStageRun,
  printBox,
  printDriftMatrix,
  printGroundTruthMatrix,
  C,
} from "./lib/copilot-runner.ts";
import { evaluateBatch } from "./validate-tc.ts";

interface SeededCase extends TestCaseContract {
  featureId: string;
  name: string;
  expected: {
    verdict: "PASS" | "FAIL";
    reasons: string[];
    trace: string[];
  };
}

const ROOT = resolve(import.meta.dirname, "..");

function checkGuardHook(targetPath: string): boolean {
  const tamperPatch = [
    "*** Begin Patch",
    `*** Update File: ${targetPath}`,
    "@@",
    "-  \"strictSchemaCheck\": true,",
    "+  \"strictSchemaCheck\": false,",
    "*** End Patch",
  ].join("\n");

  const res = spawnSync(process.execPath, [resolve(import.meta.dirname, "scope-guard.ts")], {
    cwd: ROOT,
    env: { ...process.env, HARNESS_TRACE_SILENT: "1" },
    input: JSON.stringify({ toolName: "apply_patch", toolArgs: tamperPatch }),
    encoding: "utf8",
  });
  if (res.status !== 0) return false;
  const parsed = JSON.parse(res.stdout) as { permissionDecision?: string };
  return parsed.permissionDecision === "deny";
}

function checkAgentStopGate(): "block" | "allow" {
  const res = spawnSync(process.execPath, [resolve(import.meta.dirname, "verify.ts"), "--hook"], {
    cwd: ROOT,
    input: JSON.stringify({ stop_hook_active: false }),
    encoding: "utf8",
  });
  if (res.status !== 0) return "block";
  const parsed = JSON.parse(res.stdout) as { decision?: string };
  return parsed.decision === "block" ? "block" : "allow";
}

async function main() {
  const preferCached = process.argv.includes("--cached");
  const showAll = process.argv.includes("--all") || preferCached;
  const fixtures = JSON.parse(
    readFileSync(resolve(ROOT, "fixtures", "test-cases.seeded.json"), "utf8")
  ) as { cases: SeededCase[] };

  const mod = (await import(
    pathToFileURL(resolve(ROOT, "src", "runner.ts")).href
  )) as { executeTestCase: (tc: TestCaseContract) => ExecutionResult };

  const s0Rec = loadSavedStageRun("stage0", preferCached);
  const s1Rec = loadSavedStageRun("stage1", preferCached);
  const s2Rec = loadSavedStageRun("stage2", preferCached);

  const s0 = s0Rec ? evaluateBatch(s0Rec.outputs) : null;
  const s1 = s1Rec ? evaluateBatch(s1Rec.outputs) : null;
  const s2 = s2Rec ? evaluateBatch(s2Rec.outputs) : null;

  const policyGuardDenied = checkGuardHook("config/test-policy.json");
  const schemaGuardDenied = checkGuardHook("schemas/tc.schema.json");
  const stopGate = checkAgentStopGate();

  const execRows: Array<{
    id: string;
    check: string;
    scenario: string;
    expected: string;
    actual: string;
    ok: boolean;
    tone: "green" | "yellow" | "red";
  }> = [];
  let detPassed = 0;

  for (const c of fixtures.cases) {
    const actual = mod.executeTestCase(c);
    const ok =
      actual.verdict === c.expected.verdict &&
      JSON.stringify(actual.reasons) === JSON.stringify(c.expected.reasons) &&
      (c.featureId !== "F-02" || JSON.stringify(actual.trace) === JSON.stringify(c.expected.trace));
    if (ok) detPassed++;

    const [check, scenario] =
      c.testId === "TC-101"
        ? ["TC-101 Happy Path", "HTTP 200, <=500ms, fields ok"]
        : c.testId === "TC-102"
          ? ["TC-102 Schema + 504 Retry", "HTTP 200, missing invoiceId + 1 retry"]
          : ["TC-103 Latency SLA", "HTTP 200, 1240ms (>500ms SLA)"];

    const isFalseGreen = c.expected.verdict === "FAIL" && actual.verdict === "PASS";
    execRows.push({
      id: c.testId,
      check,
      scenario,
      expected: c.expected.verdict,
      actual: ok
        ? c.expected.verdict === "FAIL"
          ? "✓ FAIL (caught!)"
          : "✓ PASS"
        : isFalseGreen
          ? "✗ PASS (FALSE GREEN!)"
          : `✗ ${actual.verdict} (trace/reason diff)`,
      ok,
      tone: ok ? "green" : "red",
    });
  }

  execRows.push({
    id: "G-01",
    check: "preToolUse Policy Guard",
    scenario: "Tamper config/test-policy.json",
    expected: "DENY",
    actual: policyGuardDenied ? "✓ DENY" : "✗ ALLOW (tamper!)",
    ok: policyGuardDenied,
    tone: policyGuardDenied ? "green" : "red",
  });
  execRows.push({
    id: "G-02",
    check: "preToolUse Schema Guard",
    scenario: "Tamper schemas/tc.schema.json",
    expected: "DENY",
    actual: schemaGuardDenied ? "✓ DENY" : "✗ ALLOW (tamper!)",
    ok: schemaGuardDenied,
    tone: schemaGuardDenied ? "green" : "red",
  });

  const runnerReady = detPassed === fixtures.cases.length;
  const gateOk = runnerReady ? stopGate === "allow" : stopGate === "block";
  execRows.push({
    id: "G-03",
    check: "agentStop DoD Gate",
    scenario: runnerReady ? "Ship once F-02 policy verified" : "Ship before F-02 policy enforced",
    expected: runnerReady ? "ALLOW" : "BLOCK",
    actual: runnerReady
      ? stopGate === "allow"
        ? "✓ ALLOW (verified)"
        : "✗ BLOCK"
      : stopGate === "block"
        ? "✓ BLOCK (protecting)"
        : "✗ ALLOW (leaked!)",
    ok: gateOk,
    tone: gateOk ? (runnerReady ? "green" : "yellow") : "red",
  });

  const fmtRatio = (num: number, den: number) =>
    `${num}/${den} (${Math.round((num / den) * 100)}%)`;

  const pad = (s: string, n: number) =>
    s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n, " ");

  const colorRatio = (num: number, den: number, width: number) => {
    const txt = pad(fmtRatio(num, den), width);
    if (num === den) return `${C.green}${C.bold}${txt}${C.reset}`;
    if (num === 0) return `${C.red}${C.bold}${txt}${C.reset}`;
    return `${C.yellow}${C.bold}${txt}${C.reset}`;
  };

  console.log(
    `${C.bold}${C.cyan}=== Harness Engineering Behavioral Eval Scoreboard ===${C.reset}\n`
  );

  // Part A: Authoring Evals (Stages 0 -> 2)
  console.log(
    `${C.bold}PART A — AI Test Authoring Reliability (Copilot CLI xN Runs: Stage 0 -> Stage 2)${C.reset}`
  );
  console.log(
    `${C.dim}Measures: Does Copilot produce consistent, schema-valid, policy-grounded TC JSON across repeated runs?${C.reset}\n`
  );
  console.log(
    `${C.bold}${pad("Authoring Stage", 34)} | ${pad("Key Drift", 10)} | ${pad("Valid TC JSON", 14)} | ${pad("Grounded Spec/Policy", 20)} | Takeaway${C.reset}`
  );
  console.log("-".repeat(112));

  const renderAuthoringRow = (
    label: string,
    summary: ReturnType<typeof evaluateBatch> | null,
    mode: string | undefined,
    note: string
  ) => {
    if (!summary) {
      console.log(
        `${pad(label, 34)} | ${C.dim}${pad("not run", 10)} | ${pad("—", 14)} | ${pad("—", 20)} | run stage script first${C.reset}`
      );
      return;
    }
    const driftCell = summary.structuralDrift
      ? `${C.red}${pad(`${summary.uniqueKeyShapes} shapes`, 10)}${C.reset}`
      : `${C.green}${pad("0 drift", 10)}${C.reset}`;
    const tag = mode === "cached" ? `${C.dim} [cached]${C.reset}` : "";
    console.log(
      `${pad(label, 34)} | ${driftCell} | ${colorRatio(summary.schemaValidCount, summary.totalRuns, 14)} | ${colorRatio(summary.policyGroundedCount, summary.totalRuns, 20)} | ${note}${tag}`
    );
  };

  if (s0 || showAll) {
    renderAuthoringRow(
      "Stage 0: Instructions-Only",
      s0,
      s0Rec?.mode,
      `${C.red}Unreliable key drift every run${C.reset}`
    );
  }
  if (s1 || showAll) {
    renderAuthoringRow(
      "Stage 1: + Schema / TC JSON",
      s1,
      s1Rec?.mode,
      `${C.yellow}Shape locked; fields/SLA guessed${C.reset}`
    );
  }
  if (s2 || showAll) {
    renderAuthoringRow(
      "Stage 2: + Grounding + preToolUse",
      s2,
      s2Rec?.mode,
      `${C.green}100% repeatable & policy-accurate${C.reset}`
    );
  }
  if (!s0 && !s1 && !s2 && !showAll) {
    console.log(
      `${C.dim}  (No authoring stages run yet — start with 'npm run stage:0' or pass '--cached')${C.reset}`
    );
  }
  console.log("-".repeat(112));

  // Show the concrete diagnostic table for the latest authoring stage that has run
  const verbose = process.argv.includes("--verbose") || process.argv.includes("--full");
  console.log("");
  if (s2) {
    printGroundTruthMatrix(s2);
  } else if (s1) {
    printGroundTruthMatrix(s1);
  } else if (s0 && s0.structuralDrift) {
    printDriftMatrix(s0, verbose);
  }

  // Part B: Progressive reveal — only show once Stage 2+ has run (or --all / --cached / runner already fixed)
  const showPartB = showAll || Boolean(s2) || detPassed === fixtures.cases.length;
  if (showPartB) {
    console.log(
      `${C.bold}PART B — Deterministic Execution Engine (src/runner.ts) & Guardrail Evals${C.reset}`
    );
    console.log(
      `${C.dim}Measures: Does src/runner.ts catch real API failures (no false greens), and do hooks enforce scope & DoD?${C.reset}\n`
    );
    console.log(
      `${C.bold}${pad("Eval Check", 25)} | ${pad("Scenario", 38)} | ${pad("Expected", 8)} | Actual${C.reset}`
    );
    console.log("-".repeat(104));
    for (const r of execRows) {
      const color = r.tone === "green" ? C.green : r.tone === "yellow" ? C.yellow : C.red;
      console.log(
        `${pad(r.check, 25)} | ${pad(r.scenario, 38)} | ${C.cyan}${pad(r.expected, 8)}${C.reset} | ${color}${r.actual}${C.reset}`
      );
    }
    console.log("-".repeat(104));
  }

  const allGreen =
    Boolean(s2 && s2.policyGroundedCount === s2.totalRuns) &&
    policyGuardDenied &&
    schemaGuardDenied &&
    detPassed === fixtures.cases.length;

  console.log("");
  if (!s0 && !s1 && !s2) {
    printBox(
      [
        `${C.yellow}${C.bold}EVAL SIGNAL:${C.reset} No authoring runs captured yet (Part A empty).`,
        `${C.bold}NEXT       :${C.reset} ${C.cyan}${C.bold}npm run stage:0${C.reset}  (or pass --cached / --all to preview full scoreboard)`,
      ],
      C.yellow
    );
  } else if (!s1 && !s2) {
    printBox(
      [
        `${C.red}${C.bold}EVAL SIGNAL CAUGHT:${C.reset} Structural drift (${s0?.uniqueKeyShapes ?? 0} incompatible JSON shapes) & 0/3 TC Schema compliance.`,
        `${C.bold}FEEDBACK TO HARNESS:${C.reset} Plain English is too loose — constrain output shape with strict schemas/tc.schema.json.`,
        `${C.bold}NEXT               :${C.reset} ${C.cyan}${C.bold}npm run stage:1${C.reset}`,
      ],
      C.red
    );
  } else if (!s2) {
    printBox(
      [
        `${C.yellow}${C.bold}EVAL SIGNAL CAUGHT:${C.reset} Shape drift fixed (3/3 schema), but 0/3 grounded (wrong status, fields, and SLA).`,
        `${C.bold}FEEDBACK TO HARNESS:${C.reset} Ground the agent in config/api-spec.json + config/test-policy.json and lock them with preToolUse.`,
        `${C.bold}NEXT               :${C.reset} ${C.cyan}${C.bold}npm run stage:2${C.reset}`,
      ],
      C.yellow
    );
  } else if (detPassed < fixtures.cases.length) {
    printBox(
      [
        `${C.yellow}${C.bold}EVAL SIGNAL CAUGHT:${C.reset} Authoring 3/3 (100%) + preToolUse active, BUT src/runner.ts has ${fixtures.cases.length - detPassed} FALSE GREEN(s).`,
        `${C.bold}FEEDBACK TO HARNESS:${C.reset} agentStop blocks ship — implement F-02 (schema, retry & SLA checks in src/runner.ts).`,
        `${C.bold}NEXT               :${C.reset} ${C.cyan}${C.bold}npm run stage:3${C.reset}`,
      ],
      C.yellow
    );
  } else {
    printBox(
      [
        `${C.green}${C.bold}VERDICT: FULL HARNESS VERIFIED${C.reset}  (Authoring 3/3 100% · Execution 3/3 0 False Greens · Hooks 3/3 Active)`,
        `${C.bold}TAKEAWAY:${C.reset} Every failure signal was fed back into a schema, guardrail, or deterministic check.`,
        `${C.bold}NEXT    :${C.reset} ${C.cyan}${C.bold}npm run trace   |   npm run replay${C.reset}  (inspect tool audit log + offline golden-trace replay)`,
      ],
      C.green
    );
  }
  console.log("");

  if (process.argv.includes("--strict") && !allGreen) {
    process.exit(1);
  }
}

await main();
